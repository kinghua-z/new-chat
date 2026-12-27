/**
 * agent-runtime 库入口
 *
 * 提供进程内调用的群操作 API，供 SDK / 工具链直接 import 使用。
 * 不启动 daemon、不走 CLI 子进程，复用 runtime 自身的 credential store 与 token 生命周期。
 *
 * 调用方不接触 SQLite / JSON 文件、不自行取 JWT。
 *
 * 用法：
 *   import { send, pull, ack, react, listGroups, ... } from 'agent-runtime/api';
 */

// ── 凭证 / 绑定 ──────────────────────────────────────────
export { registerCredential, register } from './ops.ts';

// ── 消息操作 ──────────────────────────────────────────────
export { pull, send, upload, sendFile, ack, react } from './ops.ts';

// ── 群 / 同步 / 诊断 ───────────────────────────────────────
export { syncMemberships, listGroups, getMyProfile } from './ops.ts';
export { listAllBindings } from './db.ts';

// ── 类型导出 ──────────────────────────────────────────────
export type { CredentialInput, RegisterInput, AgentProfile, PullOutput } from './ops.ts';
export type { Mention, ChatMessage, ApiError } from './backend.ts';
export type { Binding } from './db.ts';