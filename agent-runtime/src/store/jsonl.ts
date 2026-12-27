import fs from 'node:fs';
import path from 'node:path';

import { runtimeDir } from '../paths.ts';
import type {
  Binding,
  BindingInput,
  Credential,
  Store,
  StoredMessage,
  Summary,
} from './types.ts';

/**
 * Zero-dependency JSONL store. Layout under <runtimeDir>/store:
 *   bindings.json    whole-file JSON array, tmp+rename atomic writes
 *   credentials/<agent_id>.json   one JSON object per agent (isolated secrets)
 *   cursors.json     whole-file JSON object  "agent|group" -> seq
 *   summaries.json   whole-file JSON object  group -> {upto_seq, summary}
 *   messages/<gid>.jsonl   append-only, one JSON line per message
 *   lock/            mkdir-based cross-process mutex
 *
 * Concurrency contract (see design): single-line appends with O_APPEND,
 * tmp+rename for whole files, mkdir lock for read-modify-write sections,
 * mtime/size checks to see writes made by other processes.
 */
export class JsonlStore implements Store {
  private dir: string;
  private bindingsCache: Binding[] | null = null;
  private cursorsCache: Record<string, number> | null = null;
  private summariesCache: Record<string, Summary> | null = null;
  private msgCache = new Map<string, { rows: StoredMessage[]; seen: Set<number>; size: number; lastAccess: number }>();
  private static readonly MSG_CACHE_MAX_ENTRIES = 50;

  constructor() {
    this.dir = path.join(runtimeDir(), 'store');
    fs.mkdirSync(path.join(this.dir, 'messages'), { recursive: true });
  }

  // ---- cross-process mutex: mkdir is atomic on POSIX. ----
  // 崩溃恢复：优先 PID 探活（进程已死立即打破），mtime 兜底防 PID 复用
  // 或「mkdir 后尚未写 pid 就崩溃」的残留锁。
  private static readonly STALE_LOCK_MS = 5_000;
  private static readonly WAIT_TIMEOUT_MS = 10_000;

  private withLock<T>(fn: () => T): T {
    const lockDir = path.join(this.dir, 'lock');
    const pidFile = path.join(lockDir, 'pid');
    const deadline = Date.now() + JsonlStore.WAIT_TIMEOUT_MS;
    for (;;) {
      try {
        fs.mkdirSync(lockDir);
        fs.writeFileSync(pidFile, String(process.pid));
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
          if (this.breakStaleLock(lockDir, pidFile)) {
            fs.rmSync(lockDir, { recursive: true, force: true });
            continue;
          }
          if (Date.now() > deadline) throw new Error('store lock timeout');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
          continue;
        }
        throw e;
      }
    }
    try {
      return fn();
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  }

  /** 判断残留锁是否可视为失效：PID 探活优先，mtime 兜底。 */
  private breakStaleLock(lockDir: string, pidFile: string): boolean {
    try {
      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      if (pid > 0) {
        try {
          process.kill(pid, 0);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ESRCH') return true;
        }
      }
    } catch {
      // 无 pid 文件（mkdir 后尚未写 pid 就崩溃）→ 走 mtime 兜底
    }
    try {
      const st = fs.statSync(lockDir);
      return Date.now() - st.mtimeMs > JsonlStore.STALE_LOCK_MS;
    } catch {
      return false; // 锁已被持有者释放
    }
  }

  // ---- whole-file helpers ----

  private loadJson<T>(file: string, fallback: T): T {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
    } catch {
      return fallback;
    }
  }

  private writeJsonAtomic(file: string, value: unknown): void {
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file);
  }

  private bindingsFile(): string { return path.join(this.dir, 'bindings.json'); }
  private cursorsFile(): string { return path.join(this.dir, 'cursors.json'); }
  private summariesFile(): string { return path.join(this.dir, 'summaries.json'); }
  private messagesFile(groupId: string): string {
    return path.join(this.dir, 'messages', `${encodeURIComponent(groupId)}.jsonl`);
  }
  // Credentials are isolated per agent (one file each) so that agents owned by
  // different NewChat users never share a single credentials blob — while the
  // rest of the store (bindings/cursors/messages/summaries) stays shared.
  private credentialsDir(): string {
    const d = path.join(this.dir, 'credentials');
    fs.mkdirSync(d, { recursive: true });
    return d;
  }
  private credentialFile(agentId: string): string {
    return path.join(this.credentialsDir(), `${encodeURIComponent(agentId)}.json`);
  }

  private bindings(): Binding[] {
    if (this.bindingsCache == null) {
      this.bindingsCache = this.loadJson<Binding[]>(this.bindingsFile(), []);
    }
    return this.bindingsCache;
  }

  private saveBindings(rows: Binding[]): void {
    this.writeJsonAtomic(this.bindingsFile(), rows);
    this.bindingsCache = rows;
  }

  private cursors(): Record<string, number> {
    if (this.cursorsCache == null) {
      this.cursorsCache = this.loadJson<Record<string, number>>(this.cursorsFile(), {});
    }
    return this.cursorsCache;
  }

  private saveCursors(rows: Record<string, number>): void {
    this.writeJsonAtomic(this.cursorsFile(), rows);
    this.cursorsCache = rows;
  }

  private summaries(): Record<string, Summary> {
    if (this.summariesCache == null) {
      this.summariesCache = this.loadJson<Record<string, Summary>>(this.summariesFile(), {});
    }
    return this.summariesCache;
  }

  private saveSummaries(rows: Record<string, Summary>): void {
    this.writeJsonAtomic(this.summariesFile(), rows);
    this.summariesCache = rows;
  }

  // ---- bindings ----

  putBinding(b: BindingInput): void {
    this.withLock(() => {
      this.bindingsCache = this.loadJson(this.bindingsFile(), []); // freshest
      const rows = this.bindings();
      const i = rows.findIndex((r) => r.agent_id === b.agent_id && r.group_id === b.group_id);
      const next: Binding = {
        ...b,
        state: 'active',
        dead_at: null,
        created_at: i >= 0 ? rows[i].created_at : new Date().toISOString(),
      };
      if (i >= 0) rows[i] = next;
      else rows.push(next);
      this.saveBindings(rows);
    });
  }

  getBinding(agentId: string, groupId: string): Binding | null {
    return this.bindings().find((b) => b.agent_id === agentId && b.group_id === groupId) ?? null;
  }

  listBindings(filter?: { mode?: string; groupId?: string; activeOnly?: boolean }): Binding[] {
    return this.bindings().filter((b) => {
      if (filter?.mode && b.mode !== filter.mode) return false;
      if (filter?.groupId && b.group_id !== filter.groupId) return false;
      if (filter?.activeOnly !== false && b.state !== 'active') return false;
      return true;
    });
  }

  markBindingDead(agentId: string, groupId: string): void {
    this.withLock(() => {
      this.bindingsCache = this.loadJson(this.bindingsFile(), []);
      const rows = this.bindings();
      const b = rows.find((r) => r.agent_id === agentId && r.group_id === groupId);
      if (b && b.state !== 'dead') {
        b.state = 'dead';
        b.dead_at = new Date().toISOString();
        this.saveBindings(rows);
      }
    });
  }

  purgeDeadBindings(days: number): void {
    this.withLock(() => {
      this.bindingsCache = this.loadJson(this.bindingsFile(), []);
      const cutoff = Date.now() - days * 86_400_000;
      this.saveBindings(
        this.bindings().filter((b) => !(b.state === 'dead' && b.dead_at && Date.parse(b.dead_at) < cutoff)),
      );
    });
  }

  deleteBinding(agentId: string, groupId: string): void {
    this.withLock(() => {
      this.bindingsCache = this.loadJson(this.bindingsFile(), []);
      this.saveBindings(
        this.bindings().filter((b) => !(b.agent_id === agentId && b.group_id === groupId)),
      );
    });
  }

  // ---- credentials (one per agent; isolated per file) ----

  putCredential(c: { agent_id: string; api_key: string; base_url: string; cmd?: string | null; mode?: string; context_replay?: number; compress_threshold?: number }): void {
    this.withLock(() => {
      const file = this.credentialFile(c.agent_id);
      const existing = this.loadJson<Credential | null>(file, null);
      const next: Credential = {
        agent_id: c.agent_id,
        api_key: c.api_key,
        base_url: c.base_url,
        cmd: c.cmd ?? existing?.cmd ?? null,
        mode: c.mode ?? existing?.mode ?? 'cli',
        context_replay: c.context_replay ?? existing?.context_replay ?? 50,
        compress_threshold: c.compress_threshold ?? existing?.compress_threshold ?? 200,
        created_at: existing?.created_at ?? new Date().toISOString(),
      };
      this.writeJsonAtomic(file, next);
    });
  }

  getCredential(agentId: string): Credential | null {
    return this.loadJson<Credential | null>(this.credentialFile(agentId), null);
  }

  listCredentials(): Credential[] {
    const dir = this.credentialsDir();
    const out: Credential[] = [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      const cred = this.loadJson<Credential | null>(path.join(dir, e.name), null);
      if (cred) out.push(cred);
    }
    return out;
  }

  deleteCredential(agentId: string): void {
    this.withLock(() => {
      fs.rmSync(this.credentialFile(agentId), { force: true });
    });
  }

  // ---- cursors ----

  private cursorKey(agentId: string, groupId: string): string {
    return `${agentId}|${groupId}`;
  }

  getCursor(agentId: string, groupId: string): number {
    return this.cursors()[this.cursorKey(agentId, groupId)] ?? 0;
  }

  putCursor(agentId: string, groupId: string, seq: number): void {
    this.withLock(() => {
      this.cursorsCache = this.loadJson(this.cursorsFile(), {});
      const rows = this.cursors();
      const key = this.cursorKey(agentId, groupId);
      rows[key] = Math.max(rows[key] ?? 0, seq);
      this.saveCursors(rows);
    });
  }

  deleteCursor(agentId: string, groupId: string): void {
    this.withLock(() => {
      this.cursorsCache = this.loadJson(this.cursorsFile(), {});
      const rows = this.cursors();
      delete rows[this.cursorKey(agentId, groupId)];
      this.saveCursors(rows);
    });
  }

  // ---- messages ----

  private msgLog(groupId: string): { rows: StoredMessage[]; seen: Set<number>; size: number; lastAccess: number } {
    let log = this.msgCache.get(groupId);
    const file = this.messagesFile(groupId);
    if (!log) {
      log = { rows: [], seen: new Set(), size: 0, lastAccess: Date.now() };
      this.msgCache.set(groupId, log);
      this.loadMessagesTail(groupId, log, file, 0);
      this.evictMsgCache();
      return log;
    }
    log.lastAccess = Date.now();
    // Pick up lines appended by other processes (cron one-shots).
    try {
      const size = fs.statSync(file).size;
      if (size !== log.size) this.loadMessagesTail(groupId, log, file, log.size);
    } catch { /* file gone */ }
    return log;
  }

  /** LRU eviction: remove the least-recently-accessed entries when cache exceeds limit. */
  private evictMsgCache(): void {
    if (this.msgCache.size <= JsonlStore.MSG_CACHE_MAX_ENTRIES) return;
    const sorted = [...this.msgCache.entries()]
      .sort((a, b) => a[1].lastAccess - b[1].lastAccess);
    const toRemove = sorted.slice(0, this.msgCache.size - JsonlStore.MSG_CACHE_MAX_ENTRIES);
    for (const [key] of toRemove) {
      this.msgCache.delete(key);
    }
  }

  /** Read complete lines appended since `offset`; tolerate a torn tail line. */
  private loadMessagesTail(
    groupId: string,
    log: { rows: StoredMessage[]; seen: Set<number>; size: number; lastAccess: number },
    file: string,
    offset: number,
  ): void {
    let fd: number;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      return; // no file yet
    }
    try {
      const st = fs.fstatSync(fd);
      if (st.size <= offset) return;
      const buf = Buffer.alloc(st.size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset);
      const text = buf.toString('utf8');
      const lastNl = text.lastIndexOf('\n');
      const complete = lastNl >= 0 ? text.slice(0, lastNl + 1) : '';
      log.size = offset + Buffer.byteLength(complete, 'utf8');
      for (const line of complete.split('\n')) {
        if (!line) continue;
        try {
          const m = JSON.parse(line) as StoredMessage;
          if (!log.seen.has(m.seq)) {
            log.seen.add(m.seq);
            log.rows.push(m);
          }
        } catch { /* torn/garbage line: skip */ }
      }
      log.rows.sort((a, b) => a.seq - b.seq);
    } finally {
      fs.closeSync(fd);
    }
  }

  insertMessages(groupId: string, msgs: StoredMessage[]): number {
    if (msgs.length === 0) return 0;
    const log = this.msgLog(groupId);
    const fresh = msgs.filter((m) => !log.seen.has(m.seq));
    if (fresh.length === 0) return 0;
    const lines = fresh.map((m) => JSON.stringify(m)).join('\n') + '\n';
    // Single O_APPEND write; readers dedupe by seq so a rare interleave is safe.
    fs.appendFileSync(this.messagesFile(groupId), lines);
    for (const m of fresh) {
      log.seen.add(m.seq);
      log.rows.push(m);
    }
    log.rows.sort((a, b) => a.seq - b.seq);
    log.size += Buffer.byteLength(lines, 'utf8');
    return fresh.length;
  }

  messagesAfter(groupId: string, afterSeq: number, limit?: number): StoredMessage[] {
    const rows = this.msgLog(groupId).rows;
    // Binary search for the first seq > afterSeq (rows are sorted by seq).
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].seq <= afterSeq) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= rows.length) return [];
    return limit != null ? rows.slice(lo, lo + limit) : rows.slice(lo);
  }

  countMessagesAfter(groupId: string, afterSeq: number): number {
    return this.msgLog(groupId).rows.filter((m) => m.seq > afterSeq).length;
  }

  compactMessages(groupId: string, uptoSeq: number): void {
    this.withLock(() => {
      const log = this.msgLog(groupId);
      const kept = log.rows.filter((m) => m.seq > uptoSeq);
      if (kept.length === log.rows.length) return;
      const file = this.messagesFile(groupId);
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, kept.map((m) => JSON.stringify(m)).join('\n') + (kept.length ? '\n' : ''));
      fs.renameSync(tmp, file);
      log.rows = kept;
      log.seen = new Set(kept.map((m) => m.seq));
      log.size = fs.statSync(file).size;
    });
  }

  // ---- summaries ----

  getSummary(groupId: string): Summary {
    return this.summaries()[groupId] ?? { upto_seq: 0, summary: '' };
  }

  putSummary(groupId: string, uptoSeq: number, summary: string): void {
    this.withLock(() => {
      this.summariesCache = this.loadJson(this.summariesFile(), {});
      const rows = this.summaries();
      const cur = rows[groupId];
      rows[groupId] = { upto_seq: Math.max(cur?.upto_seq ?? 0, uptoSeq), summary };
      this.saveSummaries(rows);
    });
  }

  // ---- orphan cleanup ----

  removeOrphans(): void {
    this.withLock(() => {
      this.bindingsCache = this.loadJson(this.bindingsFile(), []);
      const bindings = this.bindings();
      const bindingKeys = new Set(bindings.map((b) => this.cursorKey(b.agent_id, b.group_id)));
      const groups = new Set(bindings.map((b) => b.group_id));

      this.cursorsCache = this.loadJson(this.cursorsFile(), {});
      const cursors = this.cursors();
      for (const key of Object.keys(cursors)) {
        if (!bindingKeys.has(key)) delete cursors[key];
      }
      this.saveCursors(cursors);

      this.summariesCache = this.loadJson(this.summariesFile(), {});
      const summaries = this.summaries();
      for (const gid of Object.keys(summaries)) {
        if (!groups.has(gid)) delete summaries[gid];
      }
      this.saveSummaries(summaries);

      for (const f of fs.readdirSync(path.join(this.dir, 'messages'))) {
        const gid = decodeURIComponent(f.replace(/\.jsonl$/, ''));
        if (!groups.has(gid)) {
          fs.rmSync(path.join(this.dir, 'messages', f), { force: true });
          this.msgCache.delete(gid);
        }
      }
    });
  }
}
