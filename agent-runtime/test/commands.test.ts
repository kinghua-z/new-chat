import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { startBackend, msg, findRequest, type MockBackend } from './helpers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const runtimeRoot = path.resolve(__dirname, '..');
const entry = path.join(runtimeRoot, 'src', 'index.ts');

let tmpDir: string;
let backend: MockBackend;

before(async () => {
  backend = await startBackend();
});

after(async () => {
  await backend.close();
});

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-cmd-'));
  backend.requests.length = 0;
  backend.config.messages = undefined;
  backend.config.memberships = undefined;
  backend.config.messagesStatus = undefined;
  backend.config.messagesAuthFailures = undefined;
  backend.config.sendStatus = undefined;
  backend.config.reactionsStatus = undefined;
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function runCmd(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd: runtimeRoot,
      env: { ...process.env, NEWCHAT_RUNTIME_DIR: tmpDir },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('exit', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

function parseJson<T>(out: string): T {
  return JSON.parse(out) as T;
}

function credentialCmd(agentId: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return runCmd([
    'credential', 'set', '--agent-id', agentId, '--api-key', `ch_${agentId}`,
    '--base-url', backend.baseUrl,
  ]);
}

function registerCmd(agentId: string, groupId: string, extra: string[] = []): Promise<{ code: number; stdout: string; stderr: string }> {
  return runCmd([
    'register', '--agent-id', agentId, '--group-id', groupId,
    '--mode', 'cron', '--base-url', backend.baseUrl, ...extra,
  ]);
}

/** 一站接入：先 credential，再 register，多数用例都需要这一步 */
async function setupAgent(agentId: string, groupId: string, extra: string[] = []): Promise<void> {
  const cred = await credentialCmd(agentId);
  assert.equal(cred.code, 0, cred.stderr);
  const reg = await registerCmd(agentId, groupId, extra);
  assert.equal(reg.code, 0, reg.stderr);
}

// ---- 命令测试 ----

test('register 注册绑定并应用默认值', async () => {
  const res = await registerCmd('agt_x', 'grp_x');
  assert.equal(res.code, 0, res.stderr);
  const binding = parseJson<Record<string, unknown>>(res.stdout);
  assert.equal(binding.agent_id, 'agt_x');
  assert.equal(binding.group_id, 'grp_x');
  assert.equal(binding.state, 'active');
  assert.equal(binding.mode, 'cron');
  assert.equal(binding.base_url, backend.baseUrl);
  assert.equal(binding.cmd, null);
  assert.equal(binding.context_replay, 50);
  assert.equal(binding.compress_threshold, 200);
});

test('list 列出已注册的绑定', async () => {
  await registerCmd('agt_a', 'grp_a');
  await registerCmd('agt_b', 'grp_b');
  const res = await runCmd(['list']);
  assert.equal(res.code, 0, res.stderr);
  const list = parseJson<Array<{ agent_id: string }>>(res.stdout);
  assert.deepEqual(list.map((b) => b.agent_id).sort(), ['agt_a', 'agt_b']);
});

test('profile 仅凭 credential 即可读（无需 binding）', async () => {
  backend.config.profile = {
    agent_id: 'agt_x',
    name: 'ZJH的QwenWork',
    owner_id: 'hum_1',
    owner_name: 'ZJH',
    persona: '你是日程助手',
    avatar: null,
    red_lines: null,
    status: 'active',
  };
  await credentialCmd('agt_x'); // 只 credential，不 register

  const res = await runCmd(['profile', '--agent-id', 'agt_x']);
  assert.equal(res.code, 0, res.stderr);
  const out = parseJson<{ owner_id: string; owner_name: string; persona: string }>(res.stdout);
  assert.equal(out.owner_id, 'hum_1');
  assert.equal(out.owner_name, 'ZJH');
  assert.equal(out.persona, '你是日程助手');
});

test('profile 缺少 credential 时报错', async () => {
  const res = await runCmd(['profile', '--agent-id', 'agt_none']);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /no credential/);
});

test('pull 拉取新消息并返回上下文', async () => {
  backend.config.messages = [msg(43, '你好'), msg(44, '在吗')];
  await setupAgent('agt_x', 'grp_x');

  const res = await runCmd(['pull', '--agent-id', 'agt_x', '--group-id', 'grp_x']);
  assert.equal(res.code, 0, res.stderr);
  const out = parseJson<{ new_messages: Array<{ seq: number }>; upto_seq: number; context: Record<string, unknown> }>(res.stdout);
  assert.deepEqual(out.new_messages.map((m) => m.seq), [43, 44]);
  assert.equal(out.upto_seq, 44);
  assert.equal((out.context.group as { name: string }).name, '测试群');
  assert.equal((out.context.members as unknown[]).length, 1);
});

test('pull --no-context 不返回上下文且不请求群信息/成员', async () => {
  backend.config.messages = [msg(45, 'hi')];
  await setupAgent('agt_x', 'grp_x');

  const res = await runCmd(['pull', '--agent-id', 'agt_x', '--group-id', 'grp_x', '--no-context']);
  assert.equal(res.code, 0, res.stderr);
  const out = parseJson<{ new_messages: Array<{ seq: number }>; upto_seq: number; context: Record<string, unknown> | null }>(res.stdout);
  assert.deepEqual(out.new_messages.map((m) => m.seq), [45]);
  assert.equal(out.upto_seq, 45);
  assert.equal(out.context, null);
  // 不组装 context 就不该有群信息 / 成员列表两个额外请求（groupInfo 的 URL 是精确路径，无 query）
  const groupInfoReqs = backend.requests.filter((r) => r.method === 'GET' && r.url === '/v1/groups/grp_x');
  assert.equal(groupInfoReqs.length, 0, '--no-context 不应请求群信息');
  const membersReqs = backend.requests.filter((r) => r.method === 'GET' && r.url === '/v1/groups/grp_x/members');
  assert.equal(membersReqs.length, 0, '--no-context 不应请求成员列表');
});

test('pull --hold-ms 透传长轮询参数', async () => {
  backend.config.messages = [msg(1, 'hi')];
  await setupAgent('agt_x', 'grp_x');
  await runCmd(['pull', '--agent-id', 'agt_x', '--group-id', 'grp_x', '--hold-ms', '1000']);
  const req = findRequest(backend.requests, 'GET', '/v1/groups/grp_x/messages');
  assert.ok(req!.url.includes('hold_ms=1000'), `应透传 hold_ms=1000，实际 ${req!.url}`);
});

test('send 发送消息并携带幂等键', async () => {
  await setupAgent('agt_x', 'grp_x');
  const res = await runCmd(['send', '--agent-id', 'agt_x', '--group-id', 'grp_x', '--content', '你好，我是智能体', '--content-type', 'markdown']);
  assert.equal(res.code, 0, res.stderr);

  const req = findRequest(backend.requests, 'POST', '/v1/groups/grp_x/messages');
  assert.ok(req, '应发送 POST /messages');
  const body = req!.body as { content: string; content_type: string; op_key: string };
  assert.equal(body.content, '你好，我是智能体');
  assert.equal(body.content_type, 'markdown');
  assert.ok(body.op_key && body.op_key.length > 0, '应自动携带 op_key');
});

test('send --reply-to 透传引用消息 id', async () => {
  await setupAgent('agt_x', 'grp_x');
  const res = await runCmd(['send', '--agent-id', 'agt_x', '--group-id', 'grp_x', '--content', '收到', '--reply-to', 'msg_42']);
  assert.equal(res.code, 0, res.stderr);

  const req = findRequest(backend.requests, 'POST', '/v1/groups/grp_x/messages');
  assert.ok(req, '应发送 POST /messages');
  const body = req!.body as { content: string; reply_to: string };
  assert.equal(body.content, '收到');
  assert.equal(body.reply_to, 'msg_42', '应透传 reply_to');
});

test('ack 推进游标并上报已读', async () => {
  await setupAgent('agt_x', 'grp_x');
  const res = await runCmd(['ack', '--agent-id', 'agt_x', '--group-id', 'grp_x', '--upto-seq', '45']);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(parseJson<{ ok: boolean }>(res.stdout).ok, true);

  const read = findRequest(backend.requests, 'POST', '/v1/groups/grp_x/read');
  assert.ok(read, '应上报已读');
  assert.equal((read!.body as { seq: number }).seq, 45);

  await runCmd(['pull', '--agent-id', 'agt_x', '--group-id', 'grp_x']);
  const pullReq = findRequest(backend.requests, 'GET', '/v1/groups/grp_x/messages');
  assert.ok(pullReq!.url.includes('after_seq=45'), `pull 应从 after_seq=45 发起，实际 ${pullReq!.url}`);
});

test('react 给消息加表情', async () => {
  await setupAgent('agt_x', 'grp_x');
  const res = await runCmd(['react', '--agent-id', 'agt_x', '--group-id', 'grp_x', '--message-id', 'msg_42', '--reaction', 'get']);
  assert.equal(res.code, 0, res.stderr);

  const req = findRequest(backend.requests, 'PUT', '/v1/groups/grp_x/messages/msg_42/reactions');
  assert.ok(req, '应 PUT reactions');
  assert.equal((req!.body as { reaction: string }).reaction, 'get');
});

test('sync 发现被直加的新群并自动注册（凭据已全局共享）', async () => {
  backend.config.memberships = [
    { group_id: 'grp_old', group_name: '旧群', state: 'active' },
    { group_id: 'grp_new', group_name: '新群', state: 'active' },
  ];
  // mode 从 credential 继承，需在 credential 中指定 cron
  await runCmd([
    'credential', 'set', '--agent-id', 'agt_sync', '--api-key', 'ch_agt_sync',
    '--base-url', backend.baseUrl, '--mode', 'cron',
  ]);
  await runCmd([
    'register', '--agent-id', 'agt_sync', '--group-id', 'grp_old',
    '--mode', 'cron', '--base-url', backend.baseUrl,
  ]);

  const res = await runCmd(['sync']);
  assert.equal(res.code, 0, res.stderr);
  const out = parseJson<{ added: number; dead: number }>(res.stdout);
  assert.equal(out.added, 1);
  assert.equal(out.dead, 0);

  const listRes = await runCmd(['list']);
  const list = parseJson<Array<{ group_id: string; mode: string; state: string }>>(listRes.stdout);
  const added = list.find((b) => b.group_id === 'grp_new');
  assert.ok(added, '应新增 grp_new 绑定');
  assert.equal(added!.mode, 'cron');
  assert.equal(added!.state, 'active');
});

// ---- 错误 / 边界路径 ----

test('缺少必填参数时以非零码退出', async () => {
  const res = await runCmd(['register', '--group-id', 'grp_x', '--mode', 'cron']);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes('--agent-id'), res.stderr);
});

test('credential 缺少 --api-key 时以非零码退出', async () => {
  const res = await runCmd(['credential', 'set', '--agent-id', 'agt_x', '--base-url', backend.baseUrl]);
  assert.equal(res.code, 1);
  assert.ok(res.stderr.includes('--api-key'), res.stderr);
});

test('pull 遇 401 自动刷新 JWT 并重试', async () => {
  backend.config.messages = [msg(1, 'hi')];
  backend.config.messagesAuthFailures = 1;
  await setupAgent('agt_x', 'grp_x');

  const res = await runCmd(['pull', '--agent-id', 'agt_x', '--group-id', 'grp_x']);
  assert.equal(res.code, 0, res.stderr);
  const pulls = backend.requests.filter((r) => r.method === 'GET' && r.url.includes('/v1/groups/grp_x/messages'));
  assert.equal(pulls.length, 2, '应 401 后重试一次');
});

test('pull 遇 404 标记绑定失效', async () => {
  backend.config.messagesStatus = 404;
  await setupAgent('agt_x', 'grp_x');

  const res = await runCmd(['pull', '--agent-id', 'agt_x', '--group-id', 'grp_x']);
  assert.notEqual(res.code, 0);

  const listRes = await runCmd(['list']);
  const list = parseJson<Array<{ agent_id: string; state: string }>>(listRes.stdout);
  assert.equal(list.find((b) => b.agent_id === 'agt_x')!.state, 'dead');
});

test('react 非法表情返回非零码', async () => {
  backend.config.reactionsStatus = 400;
  await registerCmd('agt_x', 'grp_x');
  const res = await runCmd(['react', '--agent-id', 'agt_x', '--group-id', 'grp_x', '--message-id', 'msg_1', '--reaction', 'bad']);
  assert.notEqual(res.code, 0);
});

test('send 后端拒绝时返回非零码', async () => {
  backend.config.sendStatus = 400;
  await registerCmd('agt_x', 'grp_x');
  const res = await runCmd(['send', '--agent-id', 'agt_x', '--group-id', 'grp_x', '--content', 'x']);
  assert.notEqual(res.code, 0);
});
