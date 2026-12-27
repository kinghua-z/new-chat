import http from 'node:http';

import type { ChatMessage } from '../src/backend.ts';

export interface RequestLog {
  method: string;
  url: string;
  body: unknown;
}

export interface BackendConfig {
  messages?: ChatMessage[];
  memberships?: Array<{ group_id: string; group_name: string; state: string }>;
  /** 覆盖 GET /messages 的响应状态（用于 404 等错误路径） */
  messagesStatus?: number;
  /** 前 N 次 GET /messages 返回 401（用于测试 JWT 自动刷新） */
  messagesAuthFailures?: number;
  /** 覆盖 POST /messages 的响应状态 */
  sendStatus?: number;
  /** 覆盖 PUT reactions 的响应状态 */
  reactionsStatus?: number;
  /** 覆盖 GET /v1/me/profile 的响应体 */
  profile?: Record<string, unknown>;
  /**
   * 覆盖 GET /v1/me/groups 的响应体（优先级高于 memberships）。
   * 未设置时由 memberships + messages 自动推导。
   */
  inboxGroups?: Array<{
    group_id: string;
    name: string;
    my_role?: string;
    state?: string;
    last_seq?: number;
    last_read_seq?: number;
    unread_count?: number;
    agent_unread_count?: number;
  }>;
  /** 覆盖 GET /v1/me/groups 的响应状态（用于 404/500 等错误） */
  inboxStatus?: number;
  /** 模拟 /v1/me/groups 长轮询延迟（ms），0=立即返回 */
  inboxHoldMs?: number;
  /** 前 N 次 GET /v1/me/groups 返回 401 */
  inboxAuthFailures?: number;
}

export interface MockBackend {
  baseUrl: string;
  requests: RequestLog[];
  config: BackendConfig;
  close: () => Promise<void>;
}

export function startBackend(): Promise<MockBackend> {
  const config: BackendConfig = {};
  const requests: RequestLog[] = [];

  const server = http.createServer((req, res) => {
    void (async () => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let body: unknown = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        /* non-JSON body */
      }
      requests.push({ method: req.method ?? '', url: req.url ?? '', body });

      const url = req.url ?? '';
      const method = req.method ?? '';
      const json = (status: number, data: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };

      if (method === 'POST' && url === '/v1/auth/agent-token') {
        return json(200, { access_token: 'test-token', expires_in: 86400 });
      }
      if (method === 'GET' && /^\/v1\/groups\/[^/]+\/messages(\?.*)?$/.test(url)) {
        if (config.messagesAuthFailures && config.messagesAuthFailures > 0) {
          config.messagesAuthFailures--;
          return json(401, { error: { code: 'unauthorized', message: 'expired' } });
        }
        if (config.messagesStatus) {
          return json(config.messagesStatus, { error: { code: 'x', message: 'forced' } });
        }
        const q = new URL(url, 'http://x');
        const after = Number(q.searchParams.get('after_seq') ?? 0);
        const hold = Number(q.searchParams.get('hold_ms') ?? 0);
        const msgs = (config.messages ?? []).filter((m) => m.seq > after);
        // 模拟长轮询：无新消息且带 hold 时稍等，避免调用方空转
        if (msgs.length === 0 && hold > 0) {
          await new Promise((r) => setTimeout(r, 50));
        }
        const last = msgs.length ? msgs[msgs.length - 1].seq : after;
        return json(200, { messages: msgs, next_after_seq: last, has_more: false });
      }
      if (method === 'POST' && /^\/v1\/groups\/[^/]+\/messages$/.test(url)) {
        if (config.sendStatus) {
          return json(config.sendStatus, { error: { code: 'bad_request', message: 'forced' } });
        }
        const b = body as { content: string; content_type: string };
        return json(201, { id: 'msg_echo', group_id: 'grp_x', seq: 100, content: b.content, content_type: b.content_type });
      }
      if (method === 'POST' && /^\/v1\/groups\/[^/]+\/read$/.test(url)) {
        return json(200, { ok: true });
      }
      if (method === 'PUT' && /^\/v1\/groups\/[^/]+\/messages\/[^/]+\/reactions$/.test(url)) {
        if (config.reactionsStatus) {
          return json(config.reactionsStatus, { error: { code: 'bad_request', message: 'invalid reaction' } });
        }
        return json(200, { reactions: [] });
      }
      if (method === 'GET' && url.startsWith('/v1/me/groups')) {
        if (config.inboxAuthFailures && config.inboxAuthFailures > 0) {
          config.inboxAuthFailures--;
          return json(401, { error: { code: 'unauthorized', message: 'expired' } });
        }
        if (config.inboxStatus) {
          return json(config.inboxStatus, { error: { code: 'x', message: 'forced' } });
        }
        const holdMs = Number(new URL(url, 'http://x').searchParams.get('hold_ms') ?? 0);
        if (config.inboxHoldMs && holdMs > 0) {
          await new Promise((r) => setTimeout(r, Math.min(config.inboxHoldMs!, holdMs)));
        }
        // inboxGroups 优先；否则由 memberships + messages 自动推导
        const groups = config.inboxGroups
          ? config.inboxGroups.map((g) => ({
              group_id: g.group_id,
              name: g.name,
              my_role: g.my_role ?? 'member',
              state: g.state ?? 'active',
              last_seq: g.last_seq ?? 0,
              last_read_seq: g.last_read_seq ?? 0,
              unread_count: g.unread_count ?? 0,
              agent_unread_count: g.agent_unread_count ?? 0,
            }))
          : (config.memberships ?? []).map((m: { group_id: string; group_name?: string; state: string }) => ({
              group_id: m.group_id,
              name: m.group_name ?? m.group_id,
              my_role: 'member',
              state: m.state,
              last_seq: config.messages ? Math.max(...config.messages.map(m2 => m2.seq), 0) : 0,
              last_read_seq: 0,
              unread_count: config.messages ? config.messages.length : 0,
              agent_unread_count: config.messages ? config.messages.length : 0,
            }));
        return json(200, { groups });
      }
      if (method === 'GET' && url === '/v1/me/profile') {
        if (config.profile) return json(200, config.profile);
        return json(404, { error: { code: 'not_found', message: 'no profile' } });
      }
      if (method === 'GET' && /^\/v1\/groups\/[^/]+\/members$/.test(url)) {
        return json(200, { members: [{ id: 'hum_1', name: '张三', typ: 'human' }] });
      }
      if (method === 'GET' && /^\/v1\/groups\/[^/]+$/.test(url)) {
        return json(200, { name: '测试群', topic: '', description: '', rules: '' });
      }
      return json(404, { error: { code: 'not_found', message: 'no route' } });
    })();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        requests,
        config,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

export function msg(seq: number, content: string, authorId?: string, authorTyp?: string): ChatMessage {
  return {
    id: `msg_${seq}`,
    group_id: 'grp_x',
    seq,
    author: { id: authorId ?? 'hum_1', name: '张三', typ: authorTyp ?? 'human' },
    kind: 'text',
    content,
    content_type: 'text',
    created_at: '2026-11-20T00:00:00',
  };
}

export function findRequest(requests: RequestLog[], method: string, urlSubstr: string): RequestLog | undefined {
  return requests.find((r) => r.method === method && r.url.includes(urlSubstr));
}

export async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return cond();
}
