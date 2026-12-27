import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Binding, BindingInput } from './db.ts';
import {
  getBinding,
  getCredential,
  getCursor,
  insertMessages,
  listBindings,
  listCredentials,
  markDead,
  messagesAfter,
  setCursor,
  upsertBinding,
  upsertCredential,
} from './db.ts';
import { BackendClient, ApiError, removeSharedToken, type ChatMessage, type Mention } from './backend.ts';
import { buildContext } from './context.ts';
import { maybeCompress } from './compress.ts';

export interface CredentialInput {
  agent_id: string;
  api_key: string;
  base_url: string;
  /** CLI command to launch the agent adapter. */
  cmd?: string | null;
  /** 'cli' or 'cron'. Default 'cli'. */
  mode?: string;
  /** Number of recent messages to include in context. Default 50. */
  context_replay?: number;
  /** Message count threshold to trigger compression. Default 200. */
  compress_threshold?: number;
}

/**
 * Persist the global credential for an agent. One credential per agent_id,
 * shared across every group. Now also stores agent-level config (cmd, mode,
 * context limits) so zero-binding agents can be fully functional.
 */
export function registerCredential(req: CredentialInput): void {
  const old = getCredential(req.agent_id);
  upsertCredential(
    req.agent_id, req.api_key, req.base_url.replace(/\/+$/, ''),
    req.cmd, req.mode, req.context_replay, req.compress_threshold,
  );
  // 仅 api_key 真正变更时才清除旧 JWT 缓存，避免无意义的 token 重交换
  if (!old || old.api_key !== req.api_key) {
    removeSharedToken(req.agent_id);
  }
}

export interface RegisterInput {
  agent_id: string;
  group_id: string;
  mode: string; // 'cli' | 'cron'
  base_url?: string;
  cmd?: string;
  context_replay?: number;
  compress_threshold?: number;
}

/**
 * Create a binding for an agent+group pair. The config (cmd, base_url,
 * context limits) is inherited from the agent's credential, not from
 * sibling bindings. Bindings are now just state markers (active/dead).
 */
export function registerFromTemplate(agentId: string, groupId: string): Binding | null {
  const cred = getCredential(agentId);
  if (!cred) return null;

  const b: BindingInput = {
    agent_id: agentId,
    group_id: groupId,
    mode: cred.mode,
    base_url: cred.base_url,
    cmd: cred.cmd,
    context_replay: cred.context_replay,
    compress_threshold: cred.compress_threshold,
  };
  upsertBinding(b);
  return getBinding(b.agent_id, b.group_id)!;
}

export function register(req: RegisterInput): Binding {
  const b: BindingInput = {
    agent_id: req.agent_id,
    group_id: req.group_id,
    mode: req.mode,
    base_url: (req.base_url ?? 'http://localhost:8081').replace(/\/+$/, ''),
    cmd: req.cmd ?? null,
    context_replay: req.context_replay ?? 50,
    compress_threshold: req.compress_threshold ?? 200,
  };
  upsertBinding(b);
  return getBinding(b.agent_id, b.group_id)!;
}

/**
 * Seed the consumption cursor from scanInbox metadata.
 * - If cursor==0 and last_read_seq>0: use last_read_seq (previously read)
 * - If cursor==0 and last_read_seq==0 but last_seq>0: use last_seq
 *   (new group with existing messages, avoid full replay)
 */
export function seedCursorFromRead(agentId: string, groupId: string, lastReadSeq: number, lastSeq = 0): void {
  const cur = getCursor(agentId, groupId);
  if (cur !== 0) return;
  if (lastReadSeq > 0) {
    setCursor(agentId, groupId, lastReadSeq);
  } else if (lastSeq > 0) {
    setCursor(agentId, groupId, lastSeq);
  }
}

/**
 * Discover seats for ALL agents with credentials (not just those with
 * bindings), register bindings for new seats, mark dead for vanished ones.
 */
export async function syncMemberships(): Promise<{ added: number; dead: number }> {
  const creds = listCredentials();
  let added = 0;
  let dead = 0;

  for (const cred of creds) {
    const client = BackendClient.fromCredential(cred.agent_id);
    let seats: Array<{ group_id: string; state: string }>;
    try {
      seats = await client.memberships();
    } catch {
      continue;
    }
    const activeSeats = new Set(seats.filter((s) => s.state === 'active').map((s) => s.group_id));

    // Register bindings for new seats.
    for (const gid of activeSeats) {
      if (getBinding(cred.agent_id, gid)) continue;
      try {
        registerFromTemplate(cred.agent_id, gid);
        added++;
      } catch { /* race — retry next round */ }
    }

    // Mark dead bindings for vanished seats.
    const bindings = listBindings().filter(
      (b) => b.agent_id === cred.agent_id && b.state === 'active',
    );
    for (const b of bindings) {
      if (!activeSeats.has(b.group_id)) {
        markDead(b.agent_id, b.group_id);
        dead++;
      }
    }
  }

  return { added, dead };
}

/**
 * Handle errors from group-level operations:
 *   - 404: seat/group gone → mark dead
 *   - 401/429/5xx: log only, don't mark dead
 */
export function handleFatalBindingError(agentId: string, groupId: string, e: unknown): void {
  if (!(e instanceof ApiError)) {
    console.error(`[agent-runtime] agent=${agentId} group=${groupId} non-API error:`, e instanceof Error ? e.message : String(e));
    return;
  }
  if (e.status === 404) {
    markDead(agentId, groupId);
    console.warn(`[agent-runtime] agent=${agentId} group=${groupId} seat gone (404) — marked dead`);
    return;
  }
  if (e.status === 401) {
    console.warn(`[agent-runtime] agent=${agentId} group=${groupId} auth failure (401) — credential may be invalid`);
    return;
  }
  if (e.status === 429) {
    console.warn(`[agent-runtime] agent=${agentId} group=${groupId} rate-limited (429) — backing off`);
    return;
  }
  if (e.status >= 500) {
    console.error(`[agent-runtime] agent=${agentId} group=${groupId} server error (${e.status}):`, e.message);
    return;
  }
  console.error(`[agent-runtime] agent=${agentId} group=${groupId} unexpected status ${e.status}:`, e.message);
}

export interface PullOutput {
  context: Record<string, unknown> | null;
  new_messages: ChatMessage[];
  upto_seq: number;
  has_more: boolean;
  next_after_seq: number;
}

export async function pull(
  agentId: string,
  groupId: string,
  holdMs: number,
  limit = 200,
  includeContext = true,
  afterSeq?: number,
): Promise<PullOutput> {
  const binding = mustBinding(agentId, groupId);
  const client = BackendClient.fromBinding(binding);
  const from = afterSeq ?? getCursor(agentId, groupId);

  const res = await client.pullMessages(from, limit, holdMs);
  if (res.messages.length > 0) {
    insertMessages(groupId, res.messages);
  }
  const stored = messagesAfter(groupId, from, limit);
  const newMessages = stored.map((m) => JSON.parse(m.payload) as ChatMessage);
  const uptoSeq = stored.length > 0 ? stored[stored.length - 1].seq : from;

  const context = includeContext ? await buildContext(client, binding, newMessages) : null;
  return {
    context,
    new_messages: newMessages,
    upto_seq: uptoSeq,
    has_more: res.has_more,
    next_after_seq: res.next_after_seq,
  };
}

/**
 * Generate a deterministic, collision-resistant op_key.
 * Includes trigger message seq and reply index so that the same
 * text sent in response to different messages produces distinct keys.
 */
export function makeOpKey(agentId: string, groupId: string, content: string, triggerSeq = 0, replyIndex = 0): string {
  const h = crypto.createHash('sha256');
  h.update(`${agentId}|${groupId}|${triggerSeq}|${replyIndex}|${content}`);
  return h.digest('hex').slice(0, 16);
}

export async function send(agentId: string, groupId: string, content: string, contentType = 'text', mentions?: Mention[], replyTo?: string, opKey?: string): Promise<unknown> {
  const binding = mustBinding(agentId, groupId);
  const client = BackendClient.fromBinding(binding);
  // CLI/HTTP 默认随机 UUID（不幂等），daemon 路径显式传 makeOpKey 做幂等
  return client.sendMessage(content, contentType, opKey ?? crypto.randomUUID(), mentions, replyTo);
}

export interface UploadResult {
  url: string;
  name: string;
  size: number;
  mime?: string;
}

export async function upload(agentId: string, groupId: string, fileName: string, data: Buffer, mimeType?: string): Promise<UploadResult> {
  const binding = mustBinding(agentId, groupId);
  const client = BackendClient.fromBinding(binding);
  return client.uploadFile(groupId, fileName, data, mimeType);
}

export async function sendFile(agentId: string, groupId: string, filePath: string, mimeType?: string, mentions?: Mention[], replyTo?: string, opKey?: string): Promise<unknown> {
  const binding = mustBinding(agentId, groupId);
  const client = BackendClient.fromBinding(binding);
  const data = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  return client.sendFileMessage(groupId, fileName, data, mimeType, mentions, replyTo, opKey);
}

export async function ack(agentId: string, groupId: string, uptoSeq: number): Promise<void> {
  const binding = mustBinding(agentId, groupId);
  const client = BackendClient.fromBinding(binding);
  setCursor(agentId, groupId, uptoSeq);
  try {
    await client.markRead(uptoSeq);
  } catch {
    // unread counter is cosmetic; the cursor is the source of truth
  }
  // Fire-and-forget: compress when the uncompressed tail grew past threshold.
  maybeCompress(binding).catch(() => {});
}

export async function react(agentId: string, groupId: string, messageId: string, reaction: string): Promise<unknown> {
  const binding = mustBinding(agentId, groupId);
  const client = BackendClient.fromBinding(binding);
  return client.addReaction(messageId, reaction);
}

function mustBinding(agentId: string, groupId: string): Binding {
  const b = getBinding(agentId, groupId);
  if (!b) throw new Error(`no binding for agent=${agentId} group=${groupId} (register first)`);
  return b;
}

export interface GroupSummary {
  group_id: string;
  name: string;
  my_role: string;
  state: string;
  created_at: string;
  last_seq: number;
  last_read_seq: number;
  unread_count: number;
  agent_unread_count?: number;
  last_message: unknown;
}

/**
 * List every group this agent is in. Uses credential (not binding)
 * so zero-binding agents can still run diagnostics.
 */
export async function listGroups(agentId: string): Promise<GroupSummary[]> {
  const cred = getCredential(agentId);
  if (!cred) {
    throw new Error(`no credential for agent=${agentId} (run credential set first)`);
  }
  const client = BackendClient.fromCredential(agentId);
  const res = (await client.api(
    'GET',
    '/v1/me/groups?include_preview=false',
  )) as { groups: GroupSummary[] };
  return res.groups;
}

export interface AgentProfile {
  agent_id: string;
  name: string;
  owner_id: string;
  owner_name: string;
  persona: string | null;
  avatar: string | null;
  red_lines: string | null;
  status: string;
}

export async function getMyProfile(agentId: string): Promise<AgentProfile> {
  const client = BackendClient.fromCredential(agentId);
  return (await client.api('GET', '/v1/me/profile')) as AgentProfile;
}