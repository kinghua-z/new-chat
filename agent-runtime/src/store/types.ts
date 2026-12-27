// Storage abstraction for agent-runtime. All operations are synchronous:
// the daemon is single-threaded and critical sections are tiny, so sync IO
// keeps every caller simple.

export interface Binding {
  agent_id: string;
  group_id: string;
  mode: string; // 'cli' | 'cron'
  base_url: string;
  cmd: string | null;
  context_replay: number;
  compress_threshold: number;
  state: string; // 'active' | 'dead'
  dead_at: string | null;
  created_at: string;
}

export interface BindingInput {
  agent_id: string;
  group_id: string;
  mode: string;
  base_url: string;
  cmd: string | null;
  context_replay: number;
  compress_threshold: number;
}

/** Global identity credential for an agent principal. One per agent_id.
 *  Now also carries the agent runtime config (cmd, mode, context limits)
 *  so that zero-binding agents can be fully functional. */
export interface Credential {
  agent_id: string;
  api_key: string;
  base_url: string;
  /** CLI command to launch the agent adapter. null = cron mode (no daemon process). */
  cmd: string | null;
  /** 'cli' or 'cron' */
  mode: string;
  /** Number of recent messages to include in context. */
  context_replay: number;
  /** Message count threshold to trigger compression. */
  compress_threshold: number;
  created_at: string;
}

export interface StoredMessage {
  seq: number;
  id: string;
  payload: string; // raw MessageDto JSON from the backend
}

export interface Summary {
  upto_seq: number;
  summary: string;
}

export interface Store {
  // bindings
  putBinding(b: BindingInput): void;
  getBinding(agentId: string, groupId: string): Binding | null;
  /** All bindings; filter by mode/groupId; dead included unless activeOnly. */
  listBindings(filter?: { mode?: string; groupId?: string; activeOnly?: boolean }): Binding[];
  markBindingDead(agentId: string, groupId: string): void;
  /** Physically delete bindings dead for longer than `days`. */
  purgeDeadBindings(days: number): void;
  deleteBinding(agentId: string, groupId: string): void;

  // credentials (one per agent_id; holds the global api_key + agent config)
  putCredential(c: { agent_id: string; api_key: string; base_url: string; cmd?: string | null; mode?: string; context_replay?: number; compress_threshold?: number }): void;
  getCredential(agentId: string): Credential | null;
  listCredentials(): Credential[];
  deleteCredential(agentId: string): void;

  // cursors
  getCursor(agentId: string, groupId: string): number;
  putCursor(agentId: string, groupId: string, seq: number): void;
  deleteCursor(agentId: string, groupId: string): void;

  // messages (append-mostly, keyed by group)
  insertMessages(groupId: string, msgs: StoredMessage[]): number;
  messagesAfter(groupId: string, afterSeq: number, limit?: number): StoredMessage[];
  countMessagesAfter(groupId: string, afterSeq: number): number;
  /** Drop messages with seq <= uptoSeq (post-compression compaction). */
  compactMessages(groupId: string, uptoSeq: number): void;

  // summaries
  getSummary(groupId: string): Summary;
  putSummary(groupId: string, uptoSeq: number, summary: string): void;

  /** Delete cursors/messages/summaries whose group/agent binding no longer exists. */
  removeOrphans(): void;
}
