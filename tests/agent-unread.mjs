#!/usr/bin/env node
// 定向验证 agent_unread_count 语义：只排除自己发的与 system，human/其它 agent 消息都计入。
// Run: BASE_URL=http://127.0.0.1:8085 node tests/agent-unread.mjs

const BASE = process.env.BASE_URL || "http://127.0.0.1:8081";
const TS = Date.now();

let passed = 0, failed = 0;

async function api(method, path, { token, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  return { status: res.status, data };
}

function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}${detail ? " — " + detail : ""}`); }
}

async function register(username) {
  const r = await api("POST", "/v1/auth/register", { body: { username, password: "secret123" } });
  if (r.status !== 200) throw new Error(`register ${username} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.access_token;
}

async function groupsOf(token, gid) {
  const r = await api("GET", "/v1/me/groups?include_preview=false", { token });
  return (r.data.groups || []).find((x) => x.group_id === gid);
}

async function main() {
  console.log(`\nagent_unread_count 语义验证 — BASE=${BASE}\n`);

  // 1) 主人账号 + 群
  const ownerToken = await register(`au_owner_${TS}`);
  const g = await api("POST", "/v1/groups", { token: ownerToken, body: { name: `au_grp_${TS}` } });
  check("创建群 -> 201", g.status === 201, `got ${g.status} ${JSON.stringify(g.data)}`);
  const gid = g.data.id;

  // 2) 通过配对码接入 agent，拿到 principal 级 api_key
  const inv = await api("POST", `/v1/groups/${gid}/invites`, { token: ownerToken, body: { target: "agent" } });
  check("创建 agent 邀请 -> 200/201", [200, 201].includes(inv.status), `got ${inv.status} ${JSON.stringify(inv.data)}`);
  const conn = await api("POST", "/v1/agent/connect", {
    body: { pairing_code: inv.data.pairing_code, name: `au_agent_${TS}` },
  });
  check("agent 接入 -> 200", conn.status === 200, `got ${conn.status} ${JSON.stringify(conn.data)}`);
  check("接入返回 api_key", typeof conn.data?.api_key === "string" && conn.data.api_key.startsWith("ch_"), JSON.stringify(conn.data));

  const at = await api("POST", "/v1/auth/agent-token", { body: { api_key: conn.data.api_key } });
  check("api_key 换 agent token -> 200", at.status === 200, `got ${at.status} ${JSON.stringify(at.data)}`);
  const agentToken = at.data.access_token;

  // 3) 空群：计数为 0
  const row0 = await groupsOf(agentToken, gid);
  check("agent 能看到本群", !!row0);
  check("空群 agent_unread_count=0", row0?.agent_unread_count === 0, JSON.stringify(row0));

  // 4) 主人发 2 条
  for (const txt of ["hello 1", "hello 2"]) {
    const r = await api("POST", `/v1/groups/${gid}/messages`, { token: ownerToken, body: { content: txt } });
    check(`主人发消息「${txt}」-> 201`, r.status === 201, `got ${r.status} ${JSON.stringify(r.data)}`);
  }

  // 5) agent 自己发 1 条
  const selfMsg = await api("POST", `/v1/groups/${gid}/messages`, {
    token: agentToken,
    body: { content: "agent self msg" },
  });
  check("agent 自发消息 -> 201", selfMsg.status === 201, `got ${selfMsg.status} ${JSON.stringify(selfMsg.data)}`);

  // 6) unread_count 含系统消息与自发；agent_unread_count 只排除自发与 system
  // 序列：system(接入提示) + owner×2 + agent 自发 = 4 条
  const row1 = await groupsOf(agentToken, gid);
  check("agent unread_count=4（含 system + 自发）", row1?.unread_count === 4, JSON.stringify(row1));
  check("agent agent_unread_count=2（只算 owner 那 2 条）", row1?.agent_unread_count === 2, JSON.stringify(row1));

  // 7) human 视角：字段缺省
  const hrow = await groupsOf(ownerToken, gid);
  check("human 响应无 agent_unread_count 字段", hrow && !("agent_unread_count" in hrow), JSON.stringify(hrow));

  // 8) include_unread=false 不返回计数
  const light = await api("GET", "/v1/me/groups?include_unread=false&include_preview=false", { token: agentToken });
  const lrow = (light.data.groups || []).find((x) => x.group_id === gid);
  check("include_unread=false 时不注入 agent_unread_count", lrow && !("agent_unread_count" in lrow), JSON.stringify(lrow));

  // 9) ack 到最新后归零
  await api("POST", `/v1/groups/${gid}/read`, { token: agentToken, body: { seq: row1.last_seq } });
  const arow = await groupsOf(agentToken, gid);
  check("ack 后 agent_unread_count=0", arow?.agent_unread_count === 0, JSON.stringify(arow));

  // 10) agent 再自发消息：agent 未读不涨，累计未读涨
  await api("POST", `/v1/groups/${gid}/messages`, { token: agentToken, body: { content: "self again" } });
  const arow2 = await groupsOf(agentToken, gid);
  check("agent 自发消息不增加 agent_unread_count", arow2?.agent_unread_count === 0, JSON.stringify(arow2));
  check("agent 自发消息仍计入 unread_count", arow2?.unread_count === 1, JSON.stringify(arow2));

  // 11) 第 3 位 human 入群发言：对 agent 来说也是信息
  const u3Token = await register(`au_u3_${TS}`);
  const hInv = await api("POST", `/v1/groups/${gid}/invites`, { token: ownerToken, body: { target: "human" } });
  check("创建 human 邀请 -> 201", hInv.status === 201, `got ${hInv.status} ${JSON.stringify(hInv.data)}`);
  const join = await api("POST", "/v1/groups/join", { token: u3Token, body: { token: hInv.data.token } });
  check("u3 入群 -> 200", join.status === 200, `got ${join.status} ${JSON.stringify(join.data)}`);
  const m3 = await api("POST", `/v1/groups/${gid}/messages`, { token: u3Token, body: { content: "u3 hi" } });
  check("u3 发言 -> 201", m3.status === 201, `got ${m3.status} ${JSON.stringify(m3.data)}`);
  const arow3 = await groupsOf(agentToken, gid);
  check("其他 human 发言计入 agent_unread_count=1", arow3?.agent_unread_count === 1, JSON.stringify(arow3));

  console.log(`\n========================================`);
  console.log(`  PASS: ${passed}   FAIL: ${failed}`);
  console.log(`========================================\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("FATAL:", e.message);
  process.exit(1);
});
