import { getBinding, getCredential, listBindings, listCredentials, markDead } from './db.ts';
import { BackendClient, ApiError, type ChatMessage, type InboxGroup, type Mention } from './backend.ts';
import { buildContext, invalidateGroupCache } from './context.ts';
import { AgentSession } from './session.ts';
import { ack, handleFatalBindingError, makeOpKey, pull, seedCursorFromRead, syncMemberships } from './ops.ts';
import { maybeCompress } from './compress.ts';
import { purgeExpired } from './db.ts';

const HOLD_MS = 45_000;
const RESCAN_MS = 10_000;
const ACTIVE_SCAN_MS = 5_000;
const IDLE_SCAN_MS = 30_000;
const MEMBERSHIP_SYNC_MS = 60_000;
const PURGE_MS = 60 * 60_000;
const BINDING_RETENTION_DAYS = 3;
const IDLE_REAP_MS = 30 * 60_000;

/** Maximum concurrent group-processing tasks per agent pump. */
const MAX_CONCURRENT_GROUPS = 3;
/** Maximum sessions per agent pump (LRU eviction beyond this). */
const MAX_SESSIONS = 10;

/**
 * Daemon — one AgentPump per agent (not per group).
 *
 * Each agent pump calls /v1/me/groups?hold_ms=N (agent-level long-poll),
 * processes unread groups with bounded concurrency, and acks.
 *
 * Scanning is driven by credentials, not bindings. This means:
 *   - register-bind (personal link, zero groups) agents are managed.
 *   - cmd, context_replay, compress_threshold come from the credential,
 *     not from per-group bindings.
 */
export class Daemon {
  private pumps = new Map<string, AgentPump>();
  private stopped = false;
  private runningTasks = new Set<Promise<void>>();

  run(): void {
    let lastMembershipSync = 0;
    let lastPurge = 0;

    const scan = (): void => {
      const creds = listCredentials();
      const agents = new Set(creds.map((c) => c.agent_id));

      // Also include agents that have bindings but no credential yet
      // (edge case: binding registered before credential).
      for (const b of listBindings('cli')) {
        agents.add(b.agent_id);
      }

      for (const agentId of agents) {
        if (!this.pumps.has(agentId)) {
          try {
            const pump = new AgentPump(agentId);
            this.pumps.set(agentId, pump);
            const task = pump.run().finally(() => {
              this.runningTasks.delete(task);
            });
            this.runningTasks.add(task);
          } catch {
            // No credential for this agent yet — skip.
          }
        }
      }
      for (const [agentId, pump] of this.pumps) {
        if (!agents.has(agentId)) {
          pump.stop();
          this.pumps.delete(agentId);
        }
      }

      const now = Date.now();
      if (now - lastMembershipSync > MEMBERSHIP_SYNC_MS) {
        lastMembershipSync = now;
        void syncMemberships().catch(() => {});
      }
      if (now - lastPurge > PURGE_MS) {
        lastPurge = now;
        purgeExpired(BINDING_RETENTION_DAYS);
      }
    };

    scan();
    const timer = setInterval(scan, RESCAN_MS);
    process.on('SIGTERM', () => this.shutdown(timer));
    process.on('SIGINT', () => this.shutdown(timer));
  }

  private shutdown(timer: NodeJS.Timeout): void {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(timer);

    for (const p of this.pumps.values()) p.stop();

    const drainTimeout = setTimeout(() => {
      console.warn('[agent-runtime] drain timed out — force exiting');
      process.exit(1);
    }, 10_000);

    Promise.allSettled(this.runningTasks).then(() => {
      clearTimeout(drainTimeout);
      process.exit(0);
    });
  }
}

class Semaphore {
  private running = 0;
  private queue: Array<() => void> = [];
  private limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  async acquire(): Promise<void> {
    if (this.running < this.limit) { this.running++; return; }
    return new Promise<void>((resolve) => { this.queue.push(resolve); });
  }

  release(): void {
    this.running--;
    const next = this.queue.shift();
    if (next) { this.running++; next(); }
  }
}

/**
 * One agent, one inbox long-poll loop.
 */
class AgentPump {
  private agentId: string;
  private stopped = false;
  private client: BackendClient;
  private sessions = new Map<string, AgentSession>();
  private scanInterval: number;
  private semaphore = new Semaphore(MAX_CONCURRENT_GROUPS);
  /** Agent config from credential — cached once at startup. */
  private cmd: string | null;

  constructor(agentId: string) {
    this.agentId = agentId;
    this.scanInterval = ACTIVE_SCAN_MS;
    this.client = BackendClient.fromCredential(agentId);
    const cred = getCredential(agentId);
    this.cmd = cred?.cmd ?? null;
  }

  /**
   * Decide whether a message should be delivered to this agent.
   *
   * Rules (OR logic — any one match delivers):
   * 1. Explicit @mention of this agent
   * 2. @all / @所有人 broadcast mention
   * 3. @all_agents / @所有 Agent broadcast mention
   * 4. @all_people / @所有成员 broadcast mention
   * 5. Message is a reply to a message sent by this agent
   *
   * Without this filter, every message in the group would trigger
   * the agent, leading to agent-to-agent reply loops.
   */
  private shouldDeliver(m: ChatMessage): boolean {
    const mentions: Mention[] = Array.isArray(m.mentions) ? (m.mentions as Mention[]) : [];

    // Rule 1: explicit @mention of this agent
    if (mentions.some((item) => item.kind === 'member' && item.id === this.agentId)) return true;

    // Rule 2: @all / @所有人
    if (mentions.some((item) => item.kind === 'all')) return true;

    // Rule 3: @all_agents / @所有 Agent
    if (mentions.some((item) => item.kind === 'all_agents')) return true;

    // Rule 4: @all_people / @所有成员
    if (mentions.some((item) => item.kind === 'all_people')) return true;

    // Rule 5: reply to a message sent by this agent
    if (m.reply_to_message) {
      const reply = m.reply_to_message as { author_id?: string };
      if (reply.author_id === this.agentId) return true;
    }

    return false;
  }

  stop(): void {
    this.stopped = true;
    for (const s of this.sessions.values()) s.close();
    this.sessions.clear();
  }

  async run(): Promise<void> {
    let backoffMs = 1_000;
    let consecutiveErrors = 0;

    while (!this.stopped) {
      try {
        const groups = await this.client.scanInbox(this.scanInterval >= IDLE_SCAN_MS ? HOLD_MS : 0);
        consecutiveErrors = 0;

        const unread = groups.filter((g) => {
          const cnt = g.agent_unread_count ?? g.unread_count;
          return g.state === 'active' && cnt > 0;
        });

        // Seed cursors: use last_read_seq, fall back to last_seq for new groups.
        for (const g of groups) {
          seedCursorFromRead(this.agentId, g.group_id, g.last_read_seq, g.last_seq);
        }

        if (unread.length > 0) {
          unread.sort((a, b) => {
            const ca = a.agent_unread_count ?? a.unread_count;
            const cb = b.agent_unread_count ?? b.unread_count;
            return cb - ca || (a.last_read_seq - b.last_read_seq);
          });

          console.log(
            `[agent-runtime] agent=${this.agentId} scan found ${unread.length} unread group(s): ${unread.map((g) => `${g.group_id}(${g.agent_unread_count ?? g.unread_count})`).join(', ')}`,
          );

          const tasks: Promise<void>[] = [];
          for (const g of unread) {
            if (this.stopped) break;
            tasks.push(this.processGroupSafe(g));
          }
          await Promise.allSettled(tasks);

          console.log(
            `[agent-runtime] agent=${this.agentId} scan completed ${unread.length} group(s)`,
          );

          this.scanInterval = ACTIVE_SCAN_MS;
        } else {
          this.scanInterval = IDLE_SCAN_MS;
        }

        backoffMs = 1_000;
      } catch (e) {
        consecutiveErrors++;
        if (e instanceof ApiError && e.status === 404) {
          console.warn(`[agent-runtime] agent=${this.agentId} credential invalid (404) — stopping pump`);
          for (const b of listBindings().filter((b) => b.agent_id === this.agentId)) {
            markDead(b.agent_id, b.group_id);
          }
          return;
        }
        if (e instanceof ApiError) {
          console.error(`[agent-runtime] agent=${this.agentId} scanInbox error (${e.status}, attempt ${consecutiveErrors}):`, e.message);
        } else {
          console.error(`[agent-runtime] agent=${this.agentId} scanInbox error (attempt ${consecutiveErrors}):`, e instanceof Error ? e.message : String(e));
        }
        const delay = Math.min(backoffMs * Math.pow(2, consecutiveErrors - 1), 30_000);
        await sleep(delay);
      }

      await sleep(this.scanInterval);
    }
  }

  private async processGroupSafe(g: InboxGroup): Promise<void> {
    await this.semaphore.acquire();
    try {
      await this.processGroup(g.group_id);
    } catch (e) {
      handleFatalBindingError(this.agentId, g.group_id, e);
    } finally {
      this.semaphore.release();
    }
  }

  private async processGroup(groupId: string): Promise<void> {
    // cmd comes from the credential, not the binding.
    if (!this.cmd) return; // cron-mode agent, daemon doesn't manage it.

    // Ensure a binding exists so pull/send/ack can look it up.
    let binding = getBinding(this.agentId, groupId);
    if (!binding) {
      const { registerFromTemplate } = await import('./ops.ts');
      binding = registerFromTemplate(this.agentId, groupId);
      if (!binding) return;
    }

    // Paginated pull.
    const MAX_PAGES = 5;
    const PAGE_SIZE = 200;
    let afterSeq: number | undefined;
    let allMessages: ChatMessage[] = [];
    let lastUptoSeq = 0;

    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await pull(this.agentId, groupId, 0, PAGE_SIZE, false, afterSeq);
      if (result.new_messages.length > 0) {
        allMessages.push(...result.new_messages);
        lastUptoSeq = result.upto_seq;
      }
      if (!result.has_more) break;
      afterSeq = result.next_after_seq;
    }

    if (allMessages.length === 0) return;

    // Filter: own messages always excluded; remaining must match at least
      // one delivery rule (mention, broadcast, or reply).
      // This prevents agent-to-agent reply loops triggered by unrelated chat.
    const pulledCount = allMessages.length;
    const toProcess = allMessages.filter(
      (m) => m.author?.id !== this.agentId && this.shouldDeliver(m),
    );
    if (toProcess.length === 0) {
      const ownCount = pulledCount - allMessages.filter((m) => m.author?.id !== this.agentId).length;
      console.log(
        `[agent-runtime] agent=${this.agentId} group=${groupId} pulled ${pulledCount} msg, 0 delivered (filtered ${pulledCount - ownCount} unrelated + ${ownCount} own)`,
      );
      if (lastUptoSeq > 0) await ack(this.agentId, groupId, lastUptoSeq);
      return;
    }

    console.log(
      `[agent-runtime] agent=${this.agentId} group=${groupId} pulled ${pulledCount} msg → delivering ${toProcess.length}`,
    );

    // System message → invalidate caches before building context.
    for (const m of allMessages) {
      if (m.kind !== 'system') continue;
      const c = m.content;
      if (/加入|被移出|离开|已接入|已移除/.test(c)) {
        invalidateGroupCache(groupId);
      }
      if (/群主已转让|群已解散/.test(c)) {
        invalidateGroupCache(groupId);
      }
    }

    // Trigger seq = last message we're replying to.
    const triggerSeq = toProcess[toProcess.length - 1].seq;

    // Build context and dispatch.
    const groupClient = BackendClient.fromBinding(binding);
    const context = await buildContext(groupClient, binding, toProcess);
    const session = this.ensureSession(groupId);
    const replies = await session.runTask({ kind: 'chat', context, messages: toProcess });

    // Send replies. Track failures strictly.
    let sendFailures = 0;
    let replyIdx = 0;
    for (const r of replies) {
      if (!r.content.trim()) { replyIdx++; continue; }
      try {
        await groupClient.sendMessage(
          r.content,
          r.content_type || 'text',
          makeOpKey(this.agentId, groupId, r.content, triggerSeq, replyIdx),
          r.mentions,
          r.reply_to,
        );
      } catch (e) {
        sendFailures++;
        console.error(
          `[agent-runtime] agent=${this.agentId} group=${groupId} failed to send reply #${replyIdx}:`,
          e instanceof Error ? e.message : String(e),
        );
      }
      replyIdx++;
    }

    // Always ack past the pulled messages. If any send failed,
    // the failed reply is lost for this batch (no re-processing)
    // but the cursor advances so the same messages aren't pulled again,
    // which would cause duplicate replies on retry.
    if (lastUptoSeq > 0) {
      await ack(this.agentId, groupId, lastUptoSeq);
    }
    if (sendFailures === 0) {
      console.log(
        `[agent-runtime] agent=${this.agentId} group=${groupId} ${replyIdx} replies sent, acked upto ${lastUptoSeq}`,
      );
      maybeCompress(binding, session).catch(() => {});
    } else {
      console.warn(
        `[agent-runtime] agent=${this.agentId} group=${groupId} ${sendFailures}/${replyIdx} replies failed, cursor advanced to ${lastUptoSeq} anyway`,
      );
    }

    this.reapIdleSessions();
  }

  private ensureSession(groupId: string): AgentSession {
    const key = `${this.agentId}:${groupId}`;
    const existing = this.sessions.get(key);
    if (existing?.isAlive()) return existing;
    existing?.close();

    if (this.sessions.size >= MAX_SESSIONS) {
      let oldestKey = '';
      let oldestTime = Infinity;
      for (const [k, s] of this.sessions) {
        if (s.lastUsedAt < oldestTime) { oldestTime = s.lastUsedAt; oldestKey = k; }
      }
      if (oldestKey) { this.sessions.get(oldestKey)?.close(); this.sessions.delete(oldestKey); }
    }

    const s = new AgentSession(this.cmd!);
    this.sessions.set(key, s);
    return s;
  }

  private reapIdleSessions(): void {
    const now = Date.now();
    for (const [key, s] of this.sessions) {
      if (now - s.lastUsedAt > IDLE_REAP_MS) { s.close(); this.sessions.delete(key); }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}