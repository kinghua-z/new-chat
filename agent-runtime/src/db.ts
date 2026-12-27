// Storage facade. The rest of the runtime only talks to these functions;
// the concrete store is chosen once here (env NEWCHAT_STORE, default jsonl).
// Swap-friendly: everything goes through the Store interface in store/types.ts.

import type { Binding, BindingInput, Credential, Store, StoredMessage, Summary } from './store/types.ts';
import { JsonlStore } from './store/jsonl.ts';
import { SqliteStore } from './store/sqlite.ts';

export type { Binding, BindingInput, Credential, StoredMessage, Summary };

let store: Store | null = null;

export function getStore(): Store {
  if (store) return store;
  const kind = process.env.NEWCHAT_STORE ?? 'jsonl';
  // SqliteStore loads node:sqlite lazily in its constructor, so importing the
  // module is safe on any Node version; only selecting it requires >= 22.5.
  if (kind === 'sqlite') {
    store = new SqliteStore();
  } else if (kind === 'jsonl') {
    store = new JsonlStore();
  } else {
    throw new Error(`unknown NEWCHAT_STORE: ${kind} (expected jsonl|sqlite)`);
  }
  return store;
}

// ---- bindings ----

export function upsertBinding(b: BindingInput): void {
  getStore().putBinding(b);
}

export function getBinding(agentId: string, groupId: string): Binding | null {
  return getStore().getBinding(agentId, groupId);
}

/** Active bindings only — pumps/dispatch never see dead ones. */
export function listBindings(mode?: string): Binding[] {
  return getStore().listBindings({ mode });
}

export function listAllBindings(): Binding[] {
  return getStore().listBindings({ activeOnly: false });
}

export function bindingsForGroup(groupId: string, mode?: string): Binding[] {
  return getStore().listBindings({ groupId, mode });
}

/** Seat gone (removed / group dissolved): keep the row for audit + later purge. */
export function markDead(agentId: string, groupId: string): void {
  getStore().markBindingDead(agentId, groupId);
}

export function removeBinding(agentId: string, groupId: string): void {
  const s = getStore();
  s.deleteBinding(agentId, groupId);
  s.deleteCursor(agentId, groupId);
}

// ---- credentials (one api_key per agent principal) ----

export function upsertCredential(agentId: string, apiKey: string, baseUrl: string, cmd?: string | null, mode?: string, contextReplay?: number, compressThreshold?: number): void {
  getStore().putCredential({ agent_id: agentId, api_key: apiKey, base_url: baseUrl, cmd, mode, context_replay: contextReplay, compress_threshold: compressThreshold });
}

export function getCredential(agentId: string): Credential | null {
  return getStore().getCredential(agentId);
}

export function listCredentials(): Credential[] {
  return getStore().listCredentials();
}

export function removeCredential(agentId: string): void {
  getStore().deleteCredential(agentId);
}

/** Physical cleanup: bindings dead past the retention window, then orphans. */
export function purgeExpired(retentionDays = 3): void {
  const s = getStore();
  s.purgeDeadBindings(retentionDays);
  s.removeOrphans();
}

// ---- cursors (per agent+group; advanced only by ack) ----

export function getCursor(agentId: string, groupId: string): number {
  return getStore().getCursor(agentId, groupId);
}

export function setCursor(agentId: string, groupId: string, seq: number): void {
  getStore().putCursor(agentId, groupId, seq);
}

// ---- messages (per group, shared by all agents in it) ----

export function insertMessages(groupId: string, msgs: Array<{ seq: number; id: string }>): number {
  const stored: StoredMessage[] = msgs.map((m) => ({
    seq: m.seq,
    id: m.id,
    payload: JSON.stringify(m),
  }));
  return getStore().insertMessages(groupId, stored);
}

export function messagesAfter(groupId: string, afterSeq: number, limit?: number): StoredMessage[] {
  return getStore().messagesAfter(groupId, afterSeq, limit);
}

export function countMessagesAfter(groupId: string, afterSeq: number): number {
  return getStore().countMessagesAfter(groupId, afterSeq);
}

// ---- rolling summaries (per group) ----

export function getSummary(groupId: string): Summary {
  return getStore().getSummary(groupId);
}

export function setSummary(groupId: string, uptoSeq: number, summary: string): void {
  const s = getStore();
  s.putSummary(groupId, uptoSeq, summary);
  // Compaction: raw messages covered by the summary are no longer needed for
  // context, but keep anything a lagging agent cursor has not consumed yet.
  const bindings = bindingsForGroup(groupId);
  const minCursor = bindings.length
    ? Math.min(...bindings.map((b) => getCursor(b.agent_id, b.group_id)))
    : uptoSeq;
  s.compactMessages(groupId, Math.min(uptoSeq, minCursor));
}
