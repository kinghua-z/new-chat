import { createRequire } from 'node:module';

import { dbPath } from '../paths.ts';
import type {
  Binding,
  BindingInput,
  Credential,
  Store,
  StoredMessage,
  Summary,
} from './types.ts';

// Loaded lazily so Node < 22.5 runtimes never touch node:sqlite unless this
// store is explicitly selected via NEWCHAT_STORE=sqlite.
type DatabaseSyncT = import('node:sqlite').DatabaseSync;

/**
 * SQLite-backed store (the original implementation). Selected with
 * NEWCHAT_STORE=sqlite; requires Node >= 22.5 (node:sqlite).
 */
export class SqliteStore implements Store {
  private db: DatabaseSyncT;

  constructor() {
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req('node:sqlite') as typeof import('node:sqlite');
    this.db = new DatabaseSync(dbPath());
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS bindings (
        agent_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        base_url TEXT NOT NULL,
        cmd TEXT,
        context_replay INTEGER NOT NULL DEFAULT 50,
        compress_threshold INTEGER NOT NULL DEFAULT 200,
        state TEXT NOT NULL DEFAULT 'active',
        dead_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (agent_id, group_id)
      );
      CREATE TABLE IF NOT EXISTS credentials (
        agent_id TEXT PRIMARY KEY,
        api_key TEXT NOT NULL,
        base_url TEXT NOT NULL,
        cmd TEXT,
        mode TEXT NOT NULL DEFAULT 'cli',
        context_replay INTEGER NOT NULL DEFAULT 50,
        compress_threshold INTEGER NOT NULL DEFAULT 200,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS cursors (
        agent_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        after_seq INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (agent_id, group_id)
      );
      CREATE TABLE IF NOT EXISTS messages (
        group_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        id TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (group_id, seq)
      );
      CREATE TABLE IF NOT EXISTS summaries (
        group_id TEXT PRIMARY KEY,
        upto_seq INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT ''
      );
    `);
  }

  putBinding(b: BindingInput): void {
    this.db.prepare(`
      INSERT INTO bindings (agent_id, group_id, mode, base_url, cmd, context_replay, compress_threshold, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active')
      ON CONFLICT (agent_id, group_id) DO UPDATE SET
        mode = excluded.mode, base_url = excluded.base_url,
        cmd = excluded.cmd, context_replay = excluded.context_replay,
        compress_threshold = excluded.compress_threshold, state = 'active', dead_at = NULL
    `).run(b.agent_id, b.group_id, b.mode, b.base_url, b.cmd, b.context_replay, b.compress_threshold);
  }

  getBinding(agentId: string, groupId: string): Binding | null {
    const row = this.db.prepare('SELECT * FROM bindings WHERE agent_id = ? AND group_id = ?')
      .get(agentId, groupId);
    return (row as unknown as Binding) ?? null;
  }

  listBindings(filter?: { mode?: string; groupId?: string; activeOnly?: boolean }): Binding[] {
    let sql = 'SELECT * FROM bindings WHERE 1=1';
    const args: string[] = [];
    if (filter?.activeOnly !== false) sql += " AND state = 'active'";
    if (filter?.mode) { sql += ' AND mode = ?'; args.push(filter.mode); }
    if (filter?.groupId) { sql += ' AND group_id = ?'; args.push(filter.groupId); }
    return this.db.prepare(sql).all(...args) as unknown as Binding[];
  }

  markBindingDead(agentId: string, groupId: string): void {
    this.db.prepare("UPDATE bindings SET state = 'dead', dead_at = datetime('now') WHERE agent_id = ? AND group_id = ?")
      .run(agentId, groupId);
  }

  purgeDeadBindings(days: number): void {
    this.db.prepare("DELETE FROM bindings WHERE state = 'dead' AND dead_at < datetime('now', '-' || ? || ' days')")
      .run(days);
  }

  deleteBinding(agentId: string, groupId: string): void {
    this.db.prepare('DELETE FROM bindings WHERE agent_id = ? AND group_id = ?').run(agentId, groupId);
  }

  // ---- credentials ----

  putCredential(c: { agent_id: string; api_key: string; base_url: string; cmd?: string | null; mode?: string; context_replay?: number; compress_threshold?: number }): void {
    this.db.prepare(`
      INSERT INTO credentials (agent_id, api_key, base_url, cmd, mode, context_replay, compress_threshold)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (agent_id) DO UPDATE SET
        api_key = excluded.api_key, base_url = excluded.base_url,
        cmd = excluded.cmd, mode = excluded.mode,
        context_replay = excluded.context_replay,
        compress_threshold = excluded.compress_threshold
    `).run(c.agent_id, c.api_key, c.base_url,
      c.cmd ?? null, c.mode ?? 'cli',
      c.context_replay ?? 50, c.compress_threshold ?? 200);
  }

  getCredential(agentId: string): Credential | null {
    const row = this.db.prepare('SELECT * FROM credentials WHERE agent_id = ?').get(agentId);
    return (row as unknown as Credential) ?? null;
  }

  listCredentials(): Credential[] {
    return this.db.prepare('SELECT * FROM credentials').all() as unknown as Credential[];
  }

  deleteCredential(agentId: string): void {
    this.db.prepare('DELETE FROM credentials WHERE agent_id = ?').run(agentId);
  }

  getCursor(agentId: string, groupId: string): number {
    const row = this.db.prepare('SELECT after_seq FROM cursors WHERE agent_id = ? AND group_id = ?')
      .get(agentId, groupId) as { after_seq: number } | undefined;
    return row?.after_seq ?? 0;
  }

  putCursor(agentId: string, groupId: string, seq: number): void {
    this.db.prepare(`
      INSERT INTO cursors (agent_id, group_id, after_seq, updated_at) VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT (agent_id, group_id) DO UPDATE SET
        after_seq = MAX(after_seq, excluded.after_seq), updated_at = excluded.updated_at
    `).run(agentId, groupId, seq);
  }

  deleteCursor(agentId: string, groupId: string): void {
    this.db.prepare('DELETE FROM cursors WHERE agent_id = ? AND group_id = ?').run(agentId, groupId);
  }

  insertMessages(groupId: string, msgs: StoredMessage[]): number {
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO messages (group_id, seq, id, payload) VALUES (?, ?, ?, ?)'
    );
    let inserted = 0;
    for (const m of msgs) inserted += Number(stmt.run(groupId, m.seq, m.id, m.payload).changes);
    return inserted;
  }

  messagesAfter(groupId: string, afterSeq: number, limit?: number): StoredMessage[] {
    const rows = limit != null
      ? this.db.prepare('SELECT seq, id, payload FROM messages WHERE group_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?').all(groupId, afterSeq, limit)
      : this.db.prepare('SELECT seq, id, payload FROM messages WHERE group_id = ? AND seq > ? ORDER BY seq ASC').all(groupId, afterSeq);
    return rows as unknown as StoredMessage[];
  }

  countMessagesAfter(groupId: string, afterSeq: number): number {
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM messages WHERE group_id = ? AND seq > ?')
      .get(groupId, afterSeq) as { c: number };
    return row.c;
  }

  compactMessages(groupId: string, uptoSeq: number): void {
    this.db.prepare('DELETE FROM messages WHERE group_id = ? AND seq <= ?').run(groupId, uptoSeq);
  }

  getSummary(groupId: string): Summary {
    const row = this.db.prepare('SELECT upto_seq, summary FROM summaries WHERE group_id = ?')
      .get(groupId) as Summary | undefined;
    return row ?? { upto_seq: 0, summary: '' };
  }

  putSummary(groupId: string, uptoSeq: number, summary: string): void {
    this.db.prepare(`
      INSERT INTO summaries (group_id, upto_seq, summary) VALUES (?, ?, ?)
      ON CONFLICT (group_id) DO UPDATE SET
        upto_seq = MAX(upto_seq, excluded.upto_seq), summary = excluded.summary
    `).run(groupId, uptoSeq, summary);
  }

  removeOrphans(): void {
    this.db.prepare('DELETE FROM cursors WHERE (agent_id, group_id) NOT IN (SELECT agent_id, group_id FROM bindings)').run();
    this.db.prepare('DELETE FROM messages WHERE group_id NOT IN (SELECT DISTINCT group_id FROM bindings)').run();
    this.db.prepare('DELETE FROM summaries WHERE group_id NOT IN (SELECT DISTINCT group_id FROM bindings)').run();
  }
}
