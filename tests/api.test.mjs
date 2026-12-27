#!/usr/bin/env node
// NewChat API smoke test — covers every endpoint with positive + negative + boundary cases.
// Run: node tests/api.test.mjs  (BASE_URL defaults to http://127.0.0.1:8081)
// 注意：后端需以 LOGIN_RATE_LIMIT=0 REGISTER_RATE_LIMIT=0（或足够大）启动，否则会被限流打断。

const BASE = process.env.BASE_URL || "http://127.0.0.1:8081";
const TS = Date.now();
// invite_only 模式下，首个账号需要一个预先种入的注册邀请码；open 模式无需设置。
const BOOTSTRAP_CODE = process.env.BOOTSTRAP_INVITE_CODE || "";
const INVITE_ONLY = !!BOOTSTRAP_CODE;

let passed = 0;
let failed = 0;
const failures = [];

function ok(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}
function eq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg || "eq"} — expected ${expected}, got ${actual}`);
}
function has(obj, key, msg) {
  if (obj == null || !(key in obj)) throw new Error(`${msg || "has"} — missing key '${key}'`);
}

async function api(method, path, { token, body, cookie } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (cookie) headers["Cookie"] = cookie;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  return { status: res.status, data, setCookie: res.headers.get("set-cookie") };
}

// 从 Set-Cookie 头串中提取指定 cookie 的值（refresh token 现在走 httpOnly cookie）
function cookieValue(setCookie, name) {
  if (!setCookie) return null;
  const m = setCookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? m[1] : null;
}

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (e) {
    failed++;
    failures.push({ name, error: e.message });
    console.log(`  \x1b[31m✗\x1b[0m ${name}  -> ${e.message}`);
  }
}

// ---------- helpers ----------
function authHeaders(token) {
  return { token };
}
function randUser(p) {
  return `${p}_${TS}`;
}

async function register(username, password = "secret123", inviteCode) {
  const body = { username, password };
  if (inviteCode) body.invite_code = inviteCode;
  const r = await api("POST", "/v1/auth/register", { body });
  return r;
}

// ---------- main ----------
const ctx = {};

async function main() {
  console.log(`\nNewChat API smoke test — BASE=${BASE}\n`);

  // ============ AUTH ============
  console.log("\n[AUTH]");
  if (INVITE_ONLY) {
    await test("register without invite code -> 400 (invite-only)", async () => {
      const r = await register(randUser("noinv"));
      eq(r.status, 400, "status");
    });

    await test("register with invalid invite code -> 404", async () => {
      const r = await register(randUser("badinv"), "secret123", "bogus-code");
      eq(r.status, 404, "status");
    });
  }

  await test("register success returns 200 + tokens", async () => {
    const r = await register(randUser("u1"), "secret123", BOOTSTRAP_CODE || undefined);
    eq(r.status, 200, "status");
    has(r.data, "access_token");
    ok(r.setCookie && r.setCookie.includes("newchat_rt"), "refresh token via httpOnly cookie");
    has(r.data.principal, "id");
    eq(r.data.principal.typ, "human");
    ctx.u1 = r.data;
    ctx.u1cookie = cookieValue(r.setCookie, "newchat_rt");
  });

  await test("register boundary: username too short -> 400", async () => {
    const r = await register("a", "secret123");
    eq(r.status, 400, "status");
  });

  await test("register boundary: username too long (>64) -> 400", async () => {
    const r = await register("x".repeat(65), "secret123");
    eq(r.status, 400, "status");
  });

  await test("register boundary: password too short (<6) -> 400", async () => {
    const r = await register(randUser("u2"), "12345");
    eq(r.status, 400, "status");
  });

  await test("register negative: duplicate username -> 409", async () => {
    const r = await register(ctx.u1.principal.name);
    eq(r.status, 409, "status");
  });

  await test("login success -> 200", async () => {
    const r = await api("POST", "/v1/auth/token", { body: { username: ctx.u1.principal.name, password: "secret123" } });
    eq(r.status, 200, "status");
    ctx.u1token = r.data.access_token;
  });

  await test("login negative: wrong password -> 401", async () => {
    const r = await api("POST", "/v1/auth/token", { body: { username: ctx.u1.principal.name, password: "wrong" } });
    eq(r.status, 401, "status");
  });

  await test("login negative: nonexistent user -> 401", async () => {
    const r = await api("POST", "/v1/auth/token", { body: { username: "no_such_user_xyz", password: "secret123" } });
    eq(r.status, 401, "status");
  });

  await test("refresh success -> 200", async () => {
    const r = await api("POST", "/v1/auth/refresh", { cookie: `newchat_rt=${ctx.u1cookie}` });
    eq(r.status, 200, "status");
    has(r.data, "access_token");
    // 轮换：新的 refresh cookie 会重新下发
    ctx.u1cookie = cookieValue(r.setCookie, "newchat_rt");
  });

  await test("refresh negative: invalid refresh token -> 401", async () => {
    const r = await api("POST", "/v1/auth/refresh", { cookie: "newchat_rt=bogus" });
    eq(r.status, 401, "status");
  });

  await test("me without token -> 401", async () => {
    const r = await api("GET", "/v1/me");
    eq(r.status, 401, "status");
  });

  await test("me with token -> 200", async () => {
    const r = await api("GET", "/v1/me", authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    eq(r.data.id, ctx.u1.principal.id);
  });

  // ============ REGISTRATION INVITES (邀请制注册) ============
  console.log("\n[REGISTRATION INVITES]");
  await test("create registration invite -> 201", async () => {
    const r = await api("POST", "/v1/invites/registration", authHeaders(ctx.u1token));
    eq(r.status, 201, "status");
    has(r.data, "token");
    eq(r.data.max_uses, 3, "max_uses=3");
    ctx.regInvite = r.data;
  });

  await test("create registration invite without token -> 401", async () => {
    const r = await api("POST", "/v1/invites/registration");
    eq(r.status, 401, "status");
  });

  await test("list registration invites -> 200", async () => {
    const r = await api("GET", "/v1/invites/registration", authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.invites.length >= 1, ">=1 invite");
  });

  await test("preview registration invite -> 200", async () => {
    const r = await api("GET", `/v1/invites/registration/${ctx.regInvite.token}`);
    eq(r.status, 200, "status");
    has(r.data.inviter, "name");
    eq(r.data.max_uses, 3, "max_uses=3");
  });

  await test("preview registration invite negative: invalid -> 404", async () => {
    const r = await api("GET", "/v1/invites/registration/bogus-token");
    eq(r.status, 404, "status");
  });

  // 用同一个邀请码注册 u2/u3/u4（恰好 3 次）
  await test("register with valid code (u2) -> 200", async () => {
    const r = await register(randUser("u2"), "secret123", ctx.regInvite.token);
    eq(r.status, 200, "status");
    ctx.u2 = r.data;
    ctx.u2token = r.data.access_token;
  });

  await test("register with valid code (u3) -> 200", async () => {
    const r = await register(randUser("u3"), "secret123", ctx.regInvite.token);
    eq(r.status, 200, "status");
    ctx.u3 = r.data;
    ctx.u3token = r.data.access_token;
  });

  await test("register with valid code (3rd use) -> 200", async () => {
    const r = await register(randUser("u4"), "secret123", ctx.regInvite.token);
    eq(r.status, 200, "status");
  });

  if (INVITE_ONLY) {
    await test("register with exhausted code (4th use) -> 403", async () => {
      const r = await register(randUser("u5"), "secret123", ctx.regInvite.token);
      eq(r.status, 403, "status");
    });
  }

  await test("revoke registration invite -> 204", async () => {
    const inv = (await api("POST", "/v1/invites/registration", authHeaders(ctx.u1token))).data;
    const r = await api("DELETE", `/v1/invites/registration/${inv.token}`, authHeaders(ctx.u1token));
    eq(r.status, 204, "status");
    ctx.revokedCode = inv.token;
  });

  if (INVITE_ONLY) {
    await test("register with revoked code -> 400", async () => {
      const r = await register(randUser("u6"), "secret123", ctx.revokedCode);
      eq(r.status, 400, "status");
    });
  }

  await test("revoke registration invite negative: not yours -> 403/404", async () => {
    const inv = (await api("POST", "/v1/invites/registration", authHeaders(ctx.u1token))).data;
    const r = await api("DELETE", `/v1/invites/registration/${inv.token}`, authHeaders(ctx.u2token));
    ok(r.status === 403 || r.status === 404, `blocked (got ${r.status})`);
  });

  // ============ GROUPS ============
  console.log("\n[GROUPS]");
  await test("create group success -> 201", async () => {
    const r = await api("POST", "/v1/groups", { token: ctx.u1token, body: { name: `g_${TS}`, topic: "hello" } });
    eq(r.status, 201, "status");
    eq(r.data.my_role, "owner");
    ctx.gid = r.data.id;
  });

  await test("create group negative: empty name -> 400", async () => {
    const r = await api("POST", "/v1/groups", { token: ctx.u1token, body: { name: "" } });
    eq(r.status, 400, "status");
  });

  await test("create group boundary: name >255 -> 400", async () => {
    const r = await api("POST", "/v1/groups", { token: ctx.u1token, body: { name: "n".repeat(256) } });
    eq(r.status, 400, "status");
  });

  await test("create group without token -> 401", async () => {
    const r = await api("POST", "/v1/groups", { body: { name: "x" } });
    eq(r.status, 401, "status");
  });

  await test("list groups -> 200 contains created group", async () => {
    const r = await api("GET", "/v1/groups", authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.groups.some((g) => g.id === ctx.gid), "group listed");
  });

  await test("get group -> 200", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    eq(r.data.id, ctx.gid);
  });

  await test("get group negative: nonexistent -> 404", async () => {
    const r = await api("GET", "/v1/groups/grp_nonexistent", authHeaders(ctx.u1token));
    eq(r.status, 404, "status");
  });

  await test("patch group success -> 200", async () => {
    const r = await api("PATCH", `/v1/groups/${ctx.gid}`, { token: ctx.u1token, body: { topic: "updated topic" } });
    eq(r.status, 200, "status");
    eq(r.data.topic, "updated topic");
  });

  await test("patch group negative: empty name -> 400", async () => {
    const r = await api("PATCH", `/v1/groups/${ctx.gid}`, { token: ctx.u1token, body: { name: "  " } });
    eq(r.status, 400, "status");
  });

  await test("patch settings negative: invalid value -> 400", async () => {
    const r = await api("PATCH", `/v1/groups/${ctx.gid}/settings`, { token: ctx.u1token, body: { invite_policy: "bogus" } });
    eq(r.status, 400, "status");
  });

  await test("patch settings success -> 200", async () => {
    const r = await api("PATCH", `/v1/groups/${ctx.gid}/settings`, { token: ctx.u1token, body: { invite_policy: "all_members" } });
    eq(r.status, 200, "status");
    eq(r.data.invite_policy, "all_members");
  });

  // ============ INVITES + JOIN (build membership) ============
  console.log("\n[INVITES / JOIN]");
  await test("create human invite -> 201", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/invites`, { token: ctx.u1token, body: { target: "human" } });
    eq(r.status, 201, "status");
    ctx.humanInviteToken = r.data.token;
    eq(r.data.target, "human");
    ok(r.data.register_token, "register_token present");
    ok(r.data.register_url, "register_url present");
    ok(r.data.join_url.includes("reg="), "join_url carries reg code");
  });

  await test("create agent invite -> 201 with pairing_code", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/invites`, { token: ctx.u1token, body: { target: "agent" } });
    eq(r.status, 201, "status");
    ok(r.data.pairing_code, "pairing_code present");
    ctx.agentInvite = r.data;
  });

  await test("create invite negative: invalid target -> 400", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/invites`, { token: ctx.u1token, body: { target: "robot" } });
    eq(r.status, 400, "status");
  });

  await test("list invites -> 200", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}/invites`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.invites.length >= 2, ">=2 invites");
  });

  await test("join negative: invalid token -> 404", async () => {
    const r = await api("POST", "/v1/groups/join", { token: ctx.u2token, body: { token: "bogus-token" } });
    eq(r.status, 404, "status");
  });

  await test("join negative: agent invite used by human -> 403", async () => {
    const r = await api("POST", "/v1/groups/join", { token: ctx.u2token, body: { token: ctx.agentInvite.token } });
    eq(r.status, 403, "status");
  });

  await test("join success (u2 via human invite) -> 200", async () => {
    const r = await api("POST", "/v1/groups/join", { token: ctx.u2token, body: { token: ctx.humanInviteToken } });
    eq(r.status, 200, "status");
    eq(r.data.group_id, ctx.gid);
    ctx.u2member = r.data.member;
  });

  await test("join negative: already member -> 200 already_member=true", async () => {
    const r = await api("POST", "/v1/groups/join", { token: ctx.u2token, body: { token: ctx.humanInviteToken } });
    eq(r.status, 200, "status");
    eq(r.data.already_member, true);
  });

  await test("revoke invite -> 204", async () => {
    const r = await api("DELETE", `/v1/invites/${ctx.agentInvite.id}`, authHeaders(ctx.u1token));
    eq(r.status, 204, "status");
  });

  await test("join negative: revoked invite -> 400", async () => {
    const r = await api("POST", "/v1/groups/join", { token: ctx.u3token, body: { token: ctx.agentInvite.token } });
    eq(r.status, 400, "status");
  });

  await test("revoke invite negative: nonexistent -> 404", async () => {
    const r = await api("DELETE", "/v1/invites/inv_nonexistent", authHeaders(ctx.u1token));
    eq(r.status, 404, "status");
  });

  // ============ MEMBERS ============
  console.log("\n[MEMBERS]");
  await test("list members -> 200 includes owner + u2", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}/members`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.members.some((m) => m.role === "owner"), "owner present");
    ok(r.data.members.some((m) => m.principal_id === ctx.u2.principal.id), "u2 present");
  });

  await test("appoint manager (owner) -> 200", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/managers`, { token: ctx.u1token, body: { principal_id: ctx.u2.principal.id } });
    eq(r.status, 200, "status");
    eq(r.data.role, "manager");
  });

  await test("appoint manager negative: non-owner -> 403", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/managers`, { token: ctx.u2token, body: { principal_id: ctx.u3.principal.id } });
    eq(r.status, 403, "status");
  });

  await test("manager cannot remove manager (u2 removes none, self-demote path) -> 403", async () => {
    // u2 is manager; appointing/removing a manager requires owner
    const r = await api("POST", `/v1/groups/${ctx.gid}/managers`, { token: ctx.u2token, body: { principal_id: ctx.u3.principal.id } });
    eq(r.status, 403, "status");
  });

  await test("demote manager (owner) -> 200", async () => {
    const r = await api("DELETE", `/v1/groups/${ctx.gid}/managers/${ctx.u2member.id}`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    eq(r.data.role, "member");
  });

  await test("remove member negative: cannot remove owner -> 403", async () => {
    const members = (await api("GET", `/v1/groups/${ctx.gid}/members`, authHeaders(ctx.u1token))).data.members;
    const owner = members.find((m) => m.role === "owner");
    const r = await api("DELETE", `/v1/groups/${ctx.gid}/members/${owner.id}`, authHeaders(ctx.u1token));
    eq(r.status, 403, "status");
  });

  await test("remove member negative: non-manager -> 403", async () => {
    const members = (await api("GET", `/v1/groups/${ctx.gid}/members`, authHeaders(ctx.u2token))).data.members;
    const victim = members.find((m) => m.role === "owner");
    const r = await api("DELETE", `/v1/groups/${ctx.gid}/members/${victim.id}`, authHeaders(ctx.u2token));
    eq(r.status, 403, "status");
  });

  // ============ AGENTS ============
  console.log("\n[AGENTS]");
  await test("create agent (owner) -> 201", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/agents`, { token: ctx.u1token, body: { name: `bot_${TS}` } });
    eq(r.status, 201, "status");
    eq(r.data.typ, "agent");
    ctx.agentMember = r.data;
  });

  await test("create agent negative: empty name -> 400", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/agents`, { token: ctx.u1token, body: { name: " " } });
    eq(r.status, 400, "status");
  });

  await test("create agent negative: member cannot -> 403", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/agents`, { token: ctx.u2token, body: { name: "nope" } });
    eq(r.status, 403, "status");
  });

  await test("agent connect negative: bad pairing code -> 404", async () => {
    const r = await api("POST", "/v1/agent/connect", { body: { pairing_code: "ZZZZ-ZZZZ", name: "bot" } });
    eq(r.status, 404, "status");
  });

  await test("agent connect success -> 200 (new agent via fresh invite)", async () => {
    const inv = (await api("POST", `/v1/groups/${ctx.gid}/invites`, { token: ctx.u1token, body: { target: "agent" } })).data;
    const r = await api("POST", "/v1/agent/connect", { body: { pairing_code: inv.pairing_code, name: `selfbot_${TS}` } });
    eq(r.status, 200, "status");
    eq(r.data.group_id, ctx.gid);
    ok(r.data.agent_id.startsWith("agt_"), "agent_id prefixed");
  });

  await test("agent join negative: bad token -> 404", async () => {
    const r = await api("POST", "/v1/agent/join", { body: { token: "bad", name: "bot" } });
    eq(r.status, 404, "status");
  });

  await test("agent join success -> 200", async () => {
    const inv = (await api("POST", `/v1/groups/${ctx.gid}/invites`, { token: ctx.u1token, body: { target: "agent" } })).data;
    const r = await api("POST", "/v1/agent/join", { body: { token: inv.token, name: `joiner_${TS}` } });
    eq(r.status, 200, "status");
    eq(r.data.group_id, ctx.gid);
  });

  // ============ PROFILE ============
  console.log("\n[PROFILE]");
  const profileAgentId = ctx.agentMember.principal_id;

  await test("read agent profile (owner) -> 200", async () => {
    const r = await api("GET", `/v1/agents/${profileAgentId}/profile`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    eq(r.data.agent_id, profileAgentId, "agent_id");
    eq(r.data.owner_id, ctx.u1.principal.id, "owner_id");
    has(r.data, "persona", "persona field");
  });

  await test("update agent profile (owner) -> 200", async () => {
    const r = await api("PUT", `/v1/agents/${profileAgentId}/profile`, {
      token: ctx.u1token,
      body: { name: `renamed_${TS}`, persona: "你是日程助手" },
    });
    eq(r.status, 200, "status");
    eq(r.data.name, `renamed_${TS}`, "name updated");
    eq(r.data.persona, "你是日程助手", "persona updated");
  });

  await test("update agent profile negative: empty name -> 400", async () => {
    const r = await api("PUT", `/v1/agents/${profileAgentId}/profile`, { token: ctx.u1token, body: { name: " " } });
    eq(r.status, 400, "status");
  });

  await test("read agent profile negative: non-owner -> 403", async () => {
    const r = await api("GET", `/v1/agents/${profileAgentId}/profile`, authHeaders(ctx.u2token));
    eq(r.status, 403, "status");
  });

  // ============ MESSAGES ============
  console.log("\n[MESSAGES]");
  await test("send message success -> 201", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/messages`, { token: ctx.u1token, body: { content: "hello world" } });
    eq(r.status, 201, "status");
    eq(r.data.content, "hello world");
    eq(r.data.author.id, ctx.u1.principal.id);
    ctx.msg1 = r.data;
  });

  await test("send message negative: empty content -> 400", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/messages`, { token: ctx.u1token, body: { content: "   " } });
    eq(r.status, 400, "status");
  });

  await test("send message negative: invalid content_type -> 400", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/messages`, { token: ctx.u1token, body: { content: "x", content_type: "html" } });
    eq(r.status, 400, "status");
  });

  await test("send message negative: non-member blocked (403/404)", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/messages`, { token: ctx.u3token, body: { content: "intruder" } });
    ok(r.status === 403 || r.status === 404, `blocked (got ${r.status})`);
  });

  await test("send message idempotency: same op_key -> 200 same id", async () => {
    const body = { content: "idem", op_key: `op_${TS}` };
    const a = await api("POST", `/v1/groups/${ctx.gid}/messages`, { token: ctx.u1token, body });
    const b = await api("POST", `/v1/groups/${ctx.gid}/messages`, { token: ctx.u1token, body });
    eq(a.status, 201, "first 201");
    eq(b.status, 200, "second 200");
    eq(a.data.id, b.data.id, "same message id");
  });

  await test("list messages after_seq -> 200", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}/messages?after_seq=0&limit=50`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.messages.length >= 2, "messages present");
    ok(typeof r.data.next_after_seq === "number", "next_after_seq numeric");
  });

  await test("list messages before_seq -> 200", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}/messages?before_seq=999999&limit=50`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
  });

  await test("list messages boundary: limit=0 clamped (no 500)", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}/messages?after_seq=0&limit=0`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.messages.length <= 1, "clamped to >=1");
  });

  await test("list messages boundary: limit=10000 clamped to 200", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}/messages?after_seq=0&limit=10000`, authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.messages.length <= 200, "clamped to <=200");
  });

  await test("list messages negative: non-member blocked (403/404)", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}/messages`, authHeaders(ctx.u3token));
    ok(r.status === 403 || r.status === 404, `blocked (got ${r.status})`);
  });

  await test("mark read success -> 204", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/read`, { token: ctx.u1token, body: { seq: ctx.msg1.seq } });
    eq(r.status, 204, "status");
  });

  await test("mark read negative: non-member blocked (403/404)", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/read`, { token: ctx.u3token, body: { seq: 1 } });
    ok(r.status === 403 || r.status === 404, `blocked (got ${r.status})`);
  });

  // ============ CONTACTS ============
  console.log("\n[CONTACTS]");
  await test("list contacts (empty) -> 200", async () => {
    const r = await api("GET", "/v1/contacts", authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(Array.isArray(r.data.contacts), "contacts array");
  });

  await test("send friend request success -> 201", async () => {
    const r = await api("POST", "/v1/friend-requests", { token: ctx.u1token, body: { to_principal_id: ctx.u3.principal.id, note: "hi" } });
    eq(r.status, 201, "status");
    eq(r.data.status, "pending");
    ctx.frid = r.data.id;
  });

  await test("send friend request negative: self -> 400", async () => {
    const r = await api("POST", "/v1/friend-requests", { token: ctx.u1token, body: { to_principal_id: ctx.u1.principal.id } });
    eq(r.status, 400, "status");
  });

  await test("send friend request negative: nonexistent -> 404", async () => {
    const r = await api("POST", "/v1/friend-requests", { token: ctx.u1token, body: { to_principal_id: "hum_nonexistent" } });
    eq(r.status, 404, "status");
  });

  await test("send friend request negative: to agent -> 400", async () => {
    const r = await api("POST", "/v1/friend-requests", { token: ctx.u1token, body: { to_principal_id: ctx.agentMember.principal_id } });
    eq(r.status, 400, "status");
  });

  await test("send friend request negative: duplicate pending -> 201 (or 409 if already friends)", async () => {
    const r = await api("POST", "/v1/friend-requests", { token: ctx.u1token, body: { to_principal_id: ctx.u3.principal.id } });
    ok(r.status === 201 || r.status === 409, "dup handled without 500");
  });

  await test("decide friend request negative: not yours -> 403", async () => {
    const r = await api("POST", `/v1/friend-requests/${ctx.frid}/decision`, { token: ctx.u2token, body: { action: "accept" } });
    eq(r.status, 403, "status");
  });

  await test("decide friend request accept -> 200", async () => {
    const r = await api("POST", `/v1/friend-requests/${ctx.frid}/decision`, { token: ctx.u3token, body: { action: "accept" } });
    eq(r.status, 200, "status");
    eq(r.data.status, "accepted");
  });

  await test("decide friend request negative: already decided -> 400", async () => {
    const r = await api("POST", `/v1/friend-requests/${ctx.frid}/decision`, { token: ctx.u3token, body: { action: "accept" } });
    eq(r.status, 400, "status");
  });

  await test("decide friend request negative: invalid action -> 400", async () => {
    const r = await api("POST", `/v1/friend-requests/${ctx.frid}/decision`, { token: ctx.u3token, body: { action: "maybe" } });
    eq(r.status, 400, "status");
  });

  await test("list contacts after accept -> has u3", async () => {
    const r = await api("GET", "/v1/contacts", authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.contacts.some((c) => c.principal_id === ctx.u3.principal.id), "u3 in contacts");
  });

  await test("personal link -> 200", async () => {
    const r = await api("POST", "/v1/me/personal-link", authHeaders(ctx.u1token));
    eq(r.status, 200, "status");
    ok(r.data.token && r.data.url, "token+url present");
    ok(r.data.register_token, "register_token present");
    ok(r.data.url.includes("reg="), "url carries reg code");
  });

  // ============ SECURITY ============
  console.log("\n[SECURITY]");
  await test("alg:none JWT rejected on protected endpoint -> 401", async () => {
    const b64u = (s) => Buffer.from(s).toString("base64url");
    const tok = `${b64u('{"alg":"none","typ":"JWT"}')}.${b64u('{"sub":"hum_1","aud":"chat","exp":9999999999}')}.`;
    const r = await api("GET", "/v1/me", authHeaders(tok));
    eq(r.status, 401, "status");
  });

  await test("garbage JWT -> 401", async () => {
    const r = await api("GET", "/v1/me", authHeaders("abc.def.ghi"));
    eq(r.status, 401, "status");
  });

  await test("SQL injection in username (register) -> no 500", async () => {
    const r = await api("POST", "/v1/auth/register", { body: { username: "x' OR '1'='1", password: "secret123" } });
    ok(r.status !== 500, `no 500 (got ${r.status})`);
  });

  await test("SQL injection in group name -> no 500", async () => {
    const r = await api("POST", "/v1/groups", { token: ctx.u1token, body: { name: "g'; DROP TABLE messages;--" } });
    ok(r.status !== 500, `no 500 (got ${r.status})`);
  });

  await test("cross-group read -> 403/404 (u3 not in group)", async () => {
    const r = await api("GET", `/v1/groups/${ctx.gid}/messages`, authHeaders(ctx.u3token));
    ok(r.status === 403 || r.status === 404, `blocked (got ${r.status})`);
  });

  await test("cross-group message send -> blocked (403/404)", async () => {
    const r = await api("POST", `/v1/groups/${ctx.gid}/messages`, { token: ctx.u3token, body: { content: "hack" } });
    ok(r.status === 403 || r.status === 404, `blocked (got ${r.status})`);
  });

  // ============ SUMMARY ============
  console.log(`\n========================================`);
  console.log(`  PASS: ${passed}   FAIL: ${failed}`);
  if (failures.length) {
    console.log(`  Failures:`);
    for (const f of failures) console.log(`    - ${f.name}: ${f.error}`);
  }
  console.log(`========================================\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(2);
});
