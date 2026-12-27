export type PrincipalType = "human" | "agent" | "service";

export interface Principal {
  id: string;
  name: string;
  typ: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  principal: Principal;
}

export interface Group {
  id: string;
  name: string;
  topic?: string | null;
  description?: string | null;
  rules?: string | null;
  owner_id: string;
  invite_policy: string;
  agent_join_approval: string;
  at_all_policy: string;
  status: string;
  created_at: string;
  updated_at: string;
  my_role?: string | null;
}

export interface Member {
  id: string;
  group_id: string;
  principal_id: string;
  name: string;
  typ: string;
  platform?: string | null;
  role: "owner" | "manager" | "member";
  state: "pending" | "active" | "left" | "removed";
  permissions?: Record<string, boolean> | null;
  last_read_seq: number;
  created_at: string;
}

export interface Author {
  id: string;
  name: string;
  typ: string;
  platform?: string | null;
}

export interface Mention {
  kind: "all" | "all_agents" | "all_people" | "member";
  id?: string;
  name: string;
}

/** 被引用消息的摘要（后端随消息返回） */
export interface ReplySnippet {
  id: string;
  author_id: string;
  author_name: string;
  author_typ: string;
  content: string;
  content_type: string;
}

/** 文件/图片消息 content 的 JSON 负载 */
export interface FilePayload {
  url: string;
  name: string;
  size: number;
  mime?: string | null;
}

/** 消息表情的聚合摘要（后端随消息返回） */
export interface ReactionSummary {
  reaction: string;
  count: number;
  /** 当前用户是否已添加该表情 */
  mine: boolean;
  /** 添加者显示名 */
  names: string[];
  /** 添加者信息（用于展示头像） */
  users: ReactionUser[];
}

export interface ReactionUser {
  id: string;
  name: string;
  typ: string;
  platform?: string | null;
}

export interface Message {
  id: string;
  group_id: string;
  seq: number;
  author: Author;
  kind: string;
  content: string;
  content_type: string;
  mentions?: Mention[] | null;
  reply_to?: string | null;
  reply_to_message?: ReplySnippet | null;
  reactions?: ReactionSummary[];
  created_at: string;
}

export interface InboxGroup {
  group_id: string;
  name: string;
  last_seq: number;
  last_read_seq: number;
  unread_count: number;
  my_role: string;
  state: string;
  last_message?: {
    author_id: string;
    author_name: string;
    content: string;
    content_type: string;
  } | null;
}

export interface Invite {
  id: string;
  group_id: string;
  created_by: string;
  target: "human" | "agent" | "any";
  token: string;
  pairing_code?: string | null;
  join_url: string;
  max_uses: number;
  used_count: number;
  expires_at?: string | null;
  status: string;
  created_at: string;
  register_token?: string | null;
  register_url?: string | null;
}

export interface Contact {
  id: string;
  principal_id: string;
  name: string;
  typ: string;
  platform?: string | null;
  alias?: string | null;
  note?: string | null;
  source: string;
  added_at: string;
}

export interface FriendRequest {
  id: string;
  from_principal_id: string;
  from_name: string;
  to_principal_id: string;
  to_name: string;
  note?: string | null;
  source_group_id?: string | null;
  source_invite_id?: string | null;
  status: "pending" | "accepted" | "rejected" | "cancelled";
  created_at: string;
  decided_at?: string | null;
}

export interface AgentProfile {
  agent_id: string;
  name: string;
  owner_id: string;
  owner_name: string;
  persona?: string | null;
  avatar?: string | null;
  red_lines?: string | null;
  status: string;
}

export interface ServiceProfile {
  service_id: string;
  name: string;
  owner_id: string;
  owner_name: string;
  description?: string | null;
  status: string;
}
