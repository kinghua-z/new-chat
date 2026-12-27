import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Binding } from './db.ts';
import { getCredential } from './db.ts';
import { tokensDir } from './paths.ts';

export interface Mention {
  /** all | all_agents | all_people | member */
  kind: string;
  /** principal_id, required for `member` */
  id?: string;
  /**
   * display name used inside the message content (e.g. "所有人" / "张三").
   * Optional at the SDK boundary — resolved server-side by `resolveMentions`
   * before posting. The backend ultimately requires it.
   */
  name?: string;
}

/** Wire shape required by the backend. */
export interface ResolvedMention extends Mention {
  name: string;
}

/** Canonical display labels for the broadcast mention kinds. */
const DEFAULT_MENTION_NAMES: Record<string, string> = {
  all: '所有人',
  all_agents: '所有 Agent',
  all_people: '所有成员',
};

export interface ChatMessage {
  id: string;
  group_id: string;
  seq: number;
  author: { id: string; name: string; typ: string; platform?: string | null };
  kind: string;
  content: string;
  content_type: string;
  mentions?: unknown;
  reply_to?: string | null;
  reply_to_message?: unknown;
  created_at: string;
}

export interface PullResult {
  messages: ChatMessage[];
  next_after_seq: number;
  has_more: boolean;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ── shared token cache ────────────────────────────────────────────
// JWT 从进程内存挪到共享文件，同一容器内 daemon / adapter / CLI 共用一份，
// 避免 `agent-runtime send` 每次都重新换一次。

interface SharedToken {
  agent_id: string;
  base_url: string;
  access_token: string;
  expires_at: number;   // Date.now() + expires_in * 1000
}

function tokenFile(agentId: string): string {
  return path.join(tokensDir(), `${encodeURIComponent(agentId)}.json`);
}

function lockFile(agentId: string): string {
  return path.join(tokensDir(), `${encodeURIComponent(agentId)}.lock`);
}

function readSharedToken(agentId: string, baseUrl: string): SharedToken | null {
  try {
    const raw = fs.readFileSync(tokenFile(agentId), 'utf8');
    const t = JSON.parse(raw) as SharedToken;
    // 校验 agent_id、base_url、且 token 至少还有 30s 有效期
    if (t.agent_id === agentId && t.base_url === baseUrl && t.expires_at > Date.now() + 30_000) {
      return t;
    }
  } catch {
    // file missing / malformed → no valid token
  }
  return null;
}

function writeSharedToken(agentId: string, baseUrl: string, accessToken: string, expiresAt: number): void {
  const file = tokenFile(agentId);
  const tmp = `${file}.tmp-${process.pid}`;
  const data: SharedToken = { agent_id: agentId, base_url: baseUrl, access_token: accessToken, expires_at: expiresAt };
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

/** 以锁文件实现简单的并发换 token 互斥（非阻塞，获取不到则跳过）。 */
function tryAcquireLock(agentId: string): boolean {
  try {
    fs.writeFileSync(lockFile(agentId), String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    return false; // 其他进程正在换 token，自己等下次
  }
}

function releaseLock(agentId: string): void {
  try { fs.rmSync(lockFile(agentId), { force: true }); } catch { /* ok */ }
}

export function removeSharedToken(agentId: string): void {
  try { fs.rmSync(tokenFile(agentId), { force: true }); } catch { /* ok */ }
}

/** HTTP client for one binding (agent + group). Caches the principal JWT. */
export class BackendClient {
  private binding: Binding;
  private apiKey: string;
  private token: string | null = null;
  private tokenExpMs = 0;

  constructor(binding: Binding, apiKey: string) {
    this.binding = binding;
    this.apiKey = apiKey;
  }

  get agentId(): string {
    return this.binding.agent_id;
  }

  get groupId(): string {
    return this.binding.group_id;
  }

  get baseUrl(): string {
    return this.binding.base_url;
  }

  /** Build a BackendClient by looking up the agent's credential from the store. */
  static fromBinding(binding: Binding): BackendClient {
    const cred = getCredential(binding.agent_id);
    if (!cred) {
      throw new Error(
        `no credential for agent=${binding.agent_id} (run \`agent-runtime credential set\` first)`,
      );
    }
    return new BackendClient(binding, cred.api_key);
  }

  /**
   * Build a BackendClient from the agent's credential alone (no group binding).
   * Used for agent-level endpoints like /v1/me/profile that are principal-scoped.
   */
  static fromCredential(agentId: string): BackendClient {
    const cred = getCredential(agentId);
    if (!cred) {
      throw new Error(
        `no credential for agent=${agentId} (run \`agent-runtime credential set\` first)`,
      );
    }
    const binding: Binding = {
      agent_id: agentId,
      group_id: '',
      mode: cred.mode,
      base_url: cred.base_url,
      cmd: cred.cmd,
      context_replay: cred.context_replay,
      compress_threshold: cred.compress_threshold,
      state: 'active',
      dead_at: null,
      created_at: '',
    };
    return new BackendClient(binding, cred.api_key);
  }

  private async token_(): Promise<string> {
    // 1. 内存缓存（进程级）
    if (this.token && Date.now() < this.tokenExpMs - 60_000) return this.token;

    // 2. 共享文件缓存（跨进程，避免 CLI 每次重新换 token）
    const shared = readSharedToken(this.binding.agent_id, this.binding.base_url);
    if (shared) {
      this.token = shared.access_token;
      this.tokenExpMs = shared.expires_at;
      return this.token;
    }

    // 3. 请求服务器换新 token（加锁防多进程并发换 token）
    if (!tryAcquireLock(this.binding.agent_id)) {
      // 其他进程正在换 token，短暂等待后重试读共享文件
      await new Promise((r) => setTimeout(r, 200));
      const retry = readSharedToken(this.binding.agent_id, this.binding.base_url);
      if (retry) {
        this.token = retry.access_token;
        this.tokenExpMs = retry.expires_at;
        return this.token;
      }
      // 等不到 → 自己换（可能多换一次，但不会死锁）
    }
    try {
      const token = await this.exchangeTokenWithRetry();
      this.token = token.access_token;
      this.tokenExpMs = Date.now() + token.expires_in * 1000;
      writeSharedToken(this.binding.agent_id, this.binding.base_url, this.token, this.tokenExpMs);
      console.log(`[agent-runtime] token refreshed for agent=${this.binding.agent_id}, expires in ${token.expires_in}s`);
      return this.token;
    } finally {
      releaseLock(this.binding.agent_id);
    }
  }

  /**
   * Exchange api_key for a JWT with retry on 429 rate limits.
   * Max 5 attempts with exponential backoff + jitter (up to ~32s total).
   */
  private async exchangeTokenWithRetry(): Promise<{ access_token: string; expires_in: number }> {
    const maxRetries = 5;
    let lastError: unknown;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const res = await fetch(`${this.binding.base_url}/v1/auth/agent-token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ api_key: this.apiKey }),
      });
      if (res.ok) {
        return (await res.json()) as { access_token: string; expires_in: number };
      }
      // 429 = transient rate limit → retry with backoff + jitter
      if (res.status === 429) {
        const baseMs = Math.min(1000 * Math.pow(2, attempt), 30_000);
        const jitter = Math.random() * baseMs * 0.3;
        const delay = Math.ceil(baseMs + jitter);
        console.warn(
          `[agent-runtime] token exchange 429 (attempt ${attempt + 1}/${maxRetries}), retrying in ${delay}ms`,
        );
        await new Promise((r) => setTimeout(r, delay));
        lastError = new ApiError(429, `agent-token: ${res.status} ${await res.text().catch(() => '')}`);
        continue;
      }
      // Non-429 error → don't retry
      throw new ApiError(res.status, `agent-token: ${res.status} ${await res.text()}`);
    }
    throw lastError;
  }

  /** Force a fresh token on next call (used after a 401). */
  invalidateToken(): void {
    console.log(`[agent-runtime] token invalidated for agent=${this.binding.agent_id}`);
    this.token = null;
    this.tokenExpMs = 0;
    removeSharedToken(this.binding.agent_id);
  }

  async api(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<unknown> {
    const doFetch = async (): Promise<Response> => {
      const token = await this.token_();
      return fetch(`${this.binding.base_url}${path}`, {
        method,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: body == null ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    };
    let res = await doFetch();
    if (res.status === 401) {
      this.invalidateToken();
      res = await doFetch();
    }
    if (!res.ok) throw new ApiError(res.status, `${method} ${path}: ${res.status} ${await res.text()}`);
    if (res.status === 204) return null;
    return res.json();
  }

  /** Incremental pull; holdMs > 0 turns it into a long-poll (server-side hold). */
  async pullMessages(afterSeq: number, limit: number, holdMs: number): Promise<PullResult> {
    const hold = Math.min(holdMs, 60_000);
    const path = `/v1/groups/${this.groupId}/messages?after_seq=${afterSeq}&limit=${limit}&hold_ms=${hold}`;
    // client timeout must exceed the server hold
    return (await this.api('GET', path, undefined, hold + 15_000)) as PullResult;
  }

  /** Latest N messages (tail mode; context warm-up fallback). */
  async tailMessages(limit: number): Promise<PullResult> {
    return (await this.api('GET', `/v1/groups/${this.groupId}/messages?limit=${limit}`)) as PullResult;
  }

  async sendMessage(content: string, contentType: string, opKey: string, mentions?: Mention[], replyTo?: string): Promise<unknown> {
    const resolved = mentions && mentions.length > 0 ? await this.resolveMentions(mentions) : undefined;
    return this.api('POST', `/v1/groups/${this.groupId}/messages`, {
      content,
      content_type: contentType,
      op_key: opKey,
      ...(resolved && resolved.length > 0 ? { mentions: resolved } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
    });
  }

  /** Upload a file to the backend, returns the public URL to embed in a message. */
  async uploadFile(
    groupId: string,
    fileName: string,
    data: Buffer,
    mimeType?: string,
  ): Promise<{ url: string; name: string; size: number; mime?: string }> {
    const boundary = `----agent-runtime-${crypto.randomUUID()}`;
    const CRLF = '\r\n';

    const parts: Buffer[] = [];
    parts.push(Buffer.from(`--${boundary}${CRLF}`));
    parts.push(Buffer.from(`Content-Disposition: form-data; name="file"; filename="${fileName}"${CRLF}`));
    if (mimeType) {
      parts.push(Buffer.from(`Content-Type: ${mimeType}${CRLF}`));
    }
    parts.push(Buffer.from(CRLF));
    parts.push(data);
    parts.push(Buffer.from(`${CRLF}--${boundary}--${CRLF}`));

    const body = Buffer.concat(parts);

    const doFetch = async (): Promise<Response> => {
      const token = await this.token_();
      return fetch(`${this.binding.base_url}/v1/groups/${groupId}/uploads`, {
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          authorization: `Bearer ${token}`,
        },
        body,
        signal: AbortSignal.timeout(30_000),
      });
    };

    let res = await doFetch();
    if (res.status === 401) {
      this.invalidateToken();
      res = await doFetch();
    }
    if (!res.ok) throw new ApiError(res.status, `upload: ${res.status} ${await res.text()}`);
    return res.json() as Promise<{ url: string; name: string; size: number; mime?: string }>;
  }

  /**
   * Send a file/image message: upload the file first, then post a message with
   * the returned URL embedded as JSON content.
   */
  async sendFileMessage(
    groupId: string,
    fileName: string,
    data: Buffer,
    mimeType?: string,
    mentions?: Mention[],
    replyTo?: string,
    opKey?: string,
  ): Promise<unknown> {
    const uploadResult = await this.uploadFile(groupId, fileName, data, mimeType);
    const contentType = mimeType?.startsWith('image/') ? 'image' : 'file';
    const content = JSON.stringify({
      url: uploadResult.url,
      name: uploadResult.name,
      size: uploadResult.size,
      mime: uploadResult.mime,
    });
    return this.sendMessage(content, contentType, opKey ?? crypto.randomUUID(), mentions, replyTo);
  }

  /**
   * Fill in `name` for each mention:
   *  - all / all_agents / all_people → canonical display labels
   *  - member → looked up from the group's member list by principal_id
   * Mentions that fail to resolve (e.g. member not in group) are dropped,
   * matching the backend's filter behavior.
   */
  private async resolveMentions(mentions: Mention[]): Promise<ResolvedMention[]> {
    const needsLookup = mentions.some((m) => m.kind === 'member' && m.id && !m.name);
    let nameById: Map<string, string> | null = null;
    if (needsLookup) {
      const res = (await this.members()) as { members?: Array<{ principal_id: string; name: string }> };
      const list = res.members ?? [];
      nameById = new Map(list.map((m) => [m.principal_id, m.name]));
    }
    const out: ResolvedMention[] = [];
    for (const m of mentions) {
      if (m.kind === 'member') {
        if (!m.id) continue;
        const name = m.name ?? nameById?.get(m.id);
        if (!name) continue; // unknown member → drop, backend would too
        out.push({ kind: 'member', id: m.id, name });
      } else if (m.kind === 'all' || m.kind === 'all_agents' || m.kind === 'all_people') {
        out.push({ kind: m.kind, name: m.name ?? DEFAULT_MENTION_NAMES[m.kind] });
      }
      // unknown kinds are dropped silently
    }
    return out;
  }

  async markRead(seq: number): Promise<void> {
    await this.api('POST', `/v1/groups/${this.groupId}/read`, { seq });
  }

  async addReaction(messageId: string, reaction: string): Promise<unknown> {
    return this.api('PUT', `/v1/groups/${this.groupId}/messages/${messageId}/reactions`, { reaction });
  }

  async groupInfo(): Promise<unknown> {
    return this.api('GET', `/v1/groups/${this.groupId}`);
  }

  async members(): Promise<unknown> {
    return this.api('GET', `/v1/groups/${this.groupId}/members`);
  }

  /** Fetch the reply-strategy.md static file from the backend (best-effort). */
  async fetchReplyStrategy(): Promise<string> {
    try {
      const res = await fetch(`${this.binding.base_url}/reply-strategy.md`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return '';
      return res.text();
    } catch {
      return '';
    }
  }

  /**
   * Every seat of this principal across groups (direct-add discovery).
   * Uses the unified /v1/me/groups endpoint with state filter and no
   * unread aggregation / preview — the lightest form.
   */
  async memberships(): Promise<Array<{ group_id: string; group_name: string; state: string }>> {
    const res = (await this.api(
      'GET',
      '/v1/me/groups?state=&include_unread=false&include_preview=false',
    )) as { groups: Array<{ group_id: string; name: string; state: string }> };
    return res.groups.map((g) => ({ group_id: g.group_id, group_name: g.name, state: g.state }));
  }

  /**
   * Agent inbox scan with optional long-poll. Returns every group this agent
   * is in, with unread counts. When holdMs > 0 and there are no unread
   * messages, the server parks until a message arrives or the hold expires.
   *
   * Principal-scoped — uses the agent credential, no group binding needed.
   */
  async scanInbox(holdMs: number): Promise<InboxGroup[]> {
    const hold = Math.min(holdMs, 60_000);
    const path = `/v1/me/groups?hold_ms=${hold}&include_preview=false`;
    // timeout must exceed the server hold
    const res = (await this.api('GET', path, undefined, hold + 15_000)) as {
      groups: InboxGroup[];
    };
    return res.groups;
  }
}

/** Wire shape returned by /v1/me/groups for agent inbox scanning. */
export interface InboxGroup {
  group_id: string;
  name: string;
  my_role: string;
  state: string;
  last_seq: number;
  last_read_seq: number;
  unread_count: number;
  agent_unread_count?: number;
}
