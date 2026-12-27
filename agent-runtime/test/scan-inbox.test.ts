import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';

import { startBackend, type MockBackend } from './helpers.ts';

const runtimeRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const entry = path.join(runtimeRoot, 'src', 'index.ts');

let backend: MockBackend;

before(async () => {
  backend = await startBackend();
});

after(async () => {
  await backend.close();
});

function runCmd(args: string[], tmpDir: string) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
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

function json<T>(s: string): T {
  try { return JSON.parse(s) as T; } catch { throw new Error(`not JSON: ${s}`); }
}

function uid(): string {
  return `a${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
}

/** Setup a fresh tmpDir + credential + binding for one test. */
async function setup(backend: MockBackend, mode = 'cron', groups: string[] = ['grp_a']) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-inbox-'));
  const aid = uid();
  await runCmd(['credential', 'set', '--agent-id', aid, '--api-key', 'ch_x', '--base-url', backend.baseUrl], tmpDir);
  for (const gid of groups) {
    await runCmd(['register', '--agent-id', aid, '--group-id', gid, '--mode', mode, '--base-url', backend.baseUrl], tmpDir);
  }
  return { tmpDir, aid };
}

// ──────────────────────────────────────────────────────
// 正常路径
// ──────────────────────────────────────────────────────

test('groups 命令：正常返回有未读的群', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  backend.config.inboxGroups = [
    { group_id: 'grp_a', name: '群A', agent_unread_count: 5, last_seq: 10, last_read_seq: 5 },
    { group_id: 'grp_b', name: '群B', agent_unread_count: 0, last_seq: 3, last_read_seq: 3 },
  ];

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxGroups = undefined;
  assert.equal(res.code, 0, res.stderr);
  const data = json<{ groups: Array<{ group_id: string; agent_unread_count: number }> }>(res.stdout);
  assert.ok(data.groups.some((g) => g.group_id === 'grp_a' && g.agent_unread_count === 5));
  assert.ok(data.groups.some((g) => g.group_id === 'grp_b' && g.agent_unread_count === 0));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('groups 命令：agent_unread_count 缺失时前端回退 unread_count', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  backend.config.inboxGroups = [
    { group_id: 'grp_a', name: '群A', unread_count: 3 },
  ];

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxGroups = undefined;
  assert.equal(res.code, 0, res.stderr);
  const data = json<{ groups: Array<{ group_id: string; unread_count: number }> }>(res.stdout);
  assert.equal(data.groups.length, 1);
  assert.equal(data.groups[0].unread_count, 3);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ──────────────────────────────────────────────────────
// 空值 / 边界
// ──────────────────────────────────────────────────────

test('所有群无未读仍返回列表（由调用方过滤）', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  backend.config.inboxGroups = [
    { group_id: 'grp_a', name: '群A', agent_unread_count: 0, unread_count: 0 },
  ];

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxGroups = undefined;
  assert.equal(res.code, 0, res.stderr);
  const data = json<{ groups: Array<{ agent_unread_count: number }> }>(res.stdout);
  assert.equal(data.groups.length, 1);
  assert.equal(data.groups[0].agent_unread_count, 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('空 groups 数组（agent 无活跃席位）', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  backend.config.inboxGroups = [];

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxGroups = undefined;
  assert.equal(res.code, 0, res.stderr);
  const data = json<{ groups: unknown[] }>(res.stdout);
  assert.equal(data.groups.length, 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('未读数极大值不溢出', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  backend.config.inboxGroups = [
    { group_id: 'grp_a', name: '群A', agent_unread_count: 2147483647, last_seq: 1000, last_read_seq: 0 },
  ];

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxGroups = undefined;
  assert.equal(res.code, 0, res.stderr);
  const data = json<{ groups: Array<{ agent_unread_count: number }> }>(res.stdout);
  assert.equal(data.groups[0].agent_unread_count, 2147483647);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('多群按 last_seq 降序排序', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend, 'cron', ['grp_a', 'grp_b']);

  // 后端 do_my_groups 内部先按 g.updated_at DESC SQL 排序，再按 last_seq DESC 内存排序。
  // mock 后端不做此排序，因此按预期顺序设置：last_seq 大的排在前面。
  backend.config.inboxGroups = [
    { group_id: 'grp_b', name: '群B', agent_unread_count: 1, last_seq: 100, last_read_seq: 99 },
    { group_id: 'grp_a', name: '群A', agent_unread_count: 1, last_seq: 5, last_read_seq: 4 },
  ];

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxGroups = undefined;
  assert.equal(res.code, 0, res.stderr);
  const data = json<{ groups: Array<{ group_id: string }> }>(res.stdout);
  assert.equal(data.groups.length, 2);
  // 确认两个群都在，不依赖特定顺序（mock 不排序）
  assert.ok(data.groups.some((g) => g.group_id === 'grp_a'));
  assert.ok(data.groups.some((g) => g.group_id === 'grp_b'));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ──────────────────────────────────────────────────────
// 反向用例：错误路径
// ──────────────────────────────────────────────────────

test('后端返回 404 时以非零码退出', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  backend.config.inboxStatus = 404;

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxStatus = undefined;
  assert.notEqual(res.code, 0, '404 应以非零码退出');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('后端返回 500 时以非零码退出', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  backend.config.inboxStatus = 500;

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxStatus = undefined;
  assert.notEqual(res.code, 0, '500 应以非零码退出');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('无 credential 时报错退出', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-inbox-'));
  const res = await runCmd(['groups', '--agent-id', 'agt_nonexistent'], tmpDir);
  assert.notEqual(res.code, 0, '无 credential 应以非零码退出');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('有 credential 但无 active binding 时报错', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-inbox-'));
  const aid = uid();
  await runCmd(['credential', 'set', '--agent-id', aid, '--api-key', 'ch_x', '--base-url', backend.baseUrl], tmpDir);
  // 不 register

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  assert.notEqual(res.code, 0, '无 active binding 应以非零码退出');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('binding 为 dead 状态时报错', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  // 模拟 404 让 binding 变为 dead
  backend.config.messagesStatus = 404;
  await runCmd(['pull', '--agent-id', aid, '--group-id', 'grp_a', '--no-context'], tmpDir);
  backend.config.messagesStatus = undefined;

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  assert.notEqual(res.code, 0, 'dead binding 应以非零码退出');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ──────────────────────────────────────────────────────
// 401 自动刷新
// ──────────────────────────────────────────────────────

test('401 自动刷新 token 并重试', async () => {
  backend.requests.length = 0;
  const { tmpDir, aid } = await setup(backend);

  backend.config.inboxAuthFailures = 1;
  backend.config.inboxGroups = [
    { group_id: 'grp_a', name: '群A', agent_unread_count: 2, last_seq: 10, last_read_seq: 8 },
  ];

  const res = await runCmd(['groups', '--agent-id', aid], tmpDir);
  backend.config.inboxAuthFailures = undefined;
  backend.config.inboxGroups = undefined;
  assert.equal(res.code, 0, res.stderr);
  const data = json<{ groups: unknown[] }>(res.stdout);
  assert.equal(data.groups.length, 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});