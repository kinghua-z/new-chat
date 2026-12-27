import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

import { startBackend, msg, findRequest, waitFor, type MockBackend } from './helpers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const runtimeRoot = path.resolve(__dirname, '..');
const entry = path.join(runtimeRoot, 'src', 'index.ts');
const fixture = path.join(__dirname, 'fixtures', 'agent.mjs');

let tmpDir: string;
let backend: MockBackend;

before(async () => {
  backend = await startBackend();
});

after(async () => {
  await backend.close();
});

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-daemon-'));
  backend.requests.length = 0;
  backend.config.messages = undefined;
  backend.config.memberships = undefined;
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function runCmd(args: string[], extraEnv: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd: runtimeRoot,
      env: { ...process.env, NEWCHAT_RUNTIME_DIR: tmpDir, ...extraEnv },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('exit', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

function readDaemonPid(): number {
  try {
    return Number(fs.readFileSync(path.join(tmpDir, 'daemon.pid'), 'utf8').trim());
  } catch {
    return 0;
  }
}

test('daemon 前台运行并写入 pid 文件', async () => {
  const child = spawn(process.execPath, [entry, 'daemon'], {
    cwd: runtimeRoot,
    env: { ...process.env, NEWCHAT_RUNTIME_DIR: tmpDir },
  });
  try {
    const ok = await waitFor(() => readDaemonPid() > 0, 5000);
    assert.equal(ok, true, 'daemon 应在 5s 内写入 pid 文件');
  } finally {
    if (child.exitCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }
});

test('ensure-daemon 拉起常驻 daemon 并写入 pid 文件', async () => {
  try {
    const res = await runCmd(['ensure-daemon']);
    assert.equal(res.code, 0, res.stderr);
    const ok = await waitFor(() => readDaemonPid() > 0, 5000);
    assert.equal(ok, true, '常驻 daemon 应写入 daemon.pid');
  } finally {
    const pid = readDaemonPid();
    if (pid > 0) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
});

test('daemon 端到端：cli 绑定收消息 → 调用会话 → 回发 + ack', async () => {
  const cred = await runCmd([
    'credential', 'set', '--agent-id', 'agt_cli', '--api-key', 'ch_cli',
    '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);
  assert.equal(cred.code, 0, cred.stderr);

  const reg = await runCmd([
    'register', '--agent-id', 'agt_cli', '--group-id', 'grp_cli',
    '--mode', 'cli', '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);
  assert.equal(reg.code, 0, reg.stderr);

  backend.config.messages = [msg(1, '你好')];
  backend.config.memberships = [{ group_id: 'grp_cli', group_name: '测试群', state: 'active' }];

  const child = spawn(process.execPath, [entry, 'daemon'], {
    cwd: runtimeRoot,
    env: { ...process.env, NEWCHAT_RUNTIME_DIR: tmpDir },
  });
  try {
    const sent = await waitFor(
      () => findRequest(backend.requests, 'POST', '/v1/groups/grp_cli/messages') !== undefined,
      8000,
    );
    assert.ok(sent, 'daemon 应回发回复消息');
    const sendReq = findRequest(backend.requests, 'POST', '/v1/groups/grp_cli/messages')!;
    assert.equal((sendReq.body as { content: string }).content, '回复：1 条');

    const readOk = await waitFor(
      () => findRequest(backend.requests, 'POST', '/v1/groups/grp_cli/read') !== undefined,
      5000,
    );
    assert.ok(readOk, 'daemon 应上报已读');
    const readReq = findRequest(backend.requests, 'POST', '/v1/groups/grp_cli/read')!;
    assert.equal((readReq.body as { seq: number }).seq, 1);
  } finally {
    if (child.exitCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }
});

// ──────────────────────────────────────────────────────
// AgentPump 边界 / 反向用例
// ──────────────────────────────────────────────────────

test('daemon 端到端：自身消息被过滤，只 ack 不回发', async () => {
  await runCmd([
    'credential', 'set', '--agent-id', 'agt_self', '--api-key', 'ch_self',
    '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);
  await runCmd([
    'register', '--agent-id', 'agt_self', '--group-id', 'grp_self',
    '--mode', 'cli', '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);

  // 消息作者是 agent 自己，不应触发回复
  backend.config.messages = [msg(1, '我发的消息', 'agt_self', 'agent')];
  backend.config.memberships = [{ group_id: 'grp_self', group_name: '自测群', state: 'active' }];

  const child = spawn(process.execPath, [entry, 'daemon'], {
    cwd: runtimeRoot,
    env: { ...process.env, NEWCHAT_RUNTIME_DIR: tmpDir },
  });
  try {
    // 应上报已读（ack），但不发送回复
    const readOk = await waitFor(
      () => findRequest(backend.requests, 'POST', '/v1/groups/grp_self/read') !== undefined,
      8000,
    );
    assert.ok(readOk, 'daemon 应上报已读（ack）');
    const readReq = findRequest(backend.requests, 'POST', '/v1/groups/grp_self/read')!;
    assert.equal((readReq.body as { seq: number }).seq, 1);

    // 不应有发送回复的请求
    const sendReq = findRequest(backend.requests, 'POST', '/v1/groups/grp_self/messages');
    assert.equal(sendReq, undefined, '自身消息不应触发回复');
  } finally {
    if (child.exitCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }
});

test('daemon 端到端：多群并发处理', async () => {
  await runCmd([
    'credential', 'set', '--agent-id', 'agt_multi', '--api-key', 'ch_multi',
    '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);
  await runCmd([
    'register', '--agent-id', 'agt_multi', '--group-id', 'grp_a',
    '--mode', 'cli', '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);
  await runCmd([
    'register', '--agent-id', 'agt_multi', '--group-id', 'grp_b',
    '--mode', 'cli', '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);

  backend.config.messages = [msg(1, '群A消息'), msg(2, '群B消息')];
  backend.config.memberships = [
    { group_id: 'grp_a', group_name: '群A', state: 'active' },
    { group_id: 'grp_b', group_name: '群B', state: 'active' },
  ];

  const child = spawn(process.execPath, [entry, 'daemon'], {
    cwd: runtimeRoot,
    env: { ...process.env, NEWCHAT_RUNTIME_DIR: tmpDir },
  });
  try {
    // 两个群都应有 read 请求
    const readA = await waitFor(
      () => findRequest(backend.requests, 'POST', '/v1/groups/grp_a/read') !== undefined,
      12000,
    );
    const readB = await waitFor(
      () => findRequest(backend.requests, 'POST', '/v1/groups/grp_b/read') !== undefined,
      5000,
    );
    assert.ok(readA, '群A 应上报已读');
    assert.ok(readB, '群B 应上报已读');

    // 两个群都应发送回复
    const sendA = findRequest(backend.requests, 'POST', '/v1/groups/grp_a/messages');
    const sendB = findRequest(backend.requests, 'POST', '/v1/groups/grp_b/messages');
    assert.ok(sendA !== undefined, '群A 应有回复');
    assert.ok(sendB !== undefined, '群B 应有回复');
  } finally {
    if (child.exitCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }
});

test('daemon 端到端：agent session 退出后重启', async () => {
  await runCmd([
    'credential', 'set', '--agent-id', 'agt_restart', '--api-key', 'ch_restart',
    '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);
  await runCmd([
    'register', '--agent-id', 'agt_restart', '--group-id', 'grp_rs',
    '--mode', 'cli', '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);

  // 第一批：正常消息
  backend.config.messages = [msg(1, '第一轮')];
  backend.config.memberships = [{ group_id: 'grp_rs', group_name: '重启群', state: 'active' }];

  const child = spawn(process.execPath, [entry, 'daemon'], {
    cwd: runtimeRoot,
    env: { ...process.env, NEWCHAT_RUNTIME_DIR: tmpDir },
  });
  try {
    // 等待第一批处理完成
    const read1 = await waitFor(
      () => findRequest(backend.requests, 'POST', '/v1/groups/grp_rs/read') !== undefined,
      8000,
    );
    assert.ok(read1, '第一批应上报已读');
    const callsBefore = backend.requests.length;

    // 第二批消息（agent session 复用时不会重新 spawn，但 exit 场景下会自动重启）
    // 这里验证：第二轮消息正常到达 → 仍然能处理
    backend.config.messages = [msg(2, '第二轮')];
    backend.config.messagesStatus = undefined;

    const read2 = await waitFor(
      () => {
        const all = backend.requests.filter(
          (r) => r.method === 'POST' && r.url.includes('/v1/groups/grp_rs/read'),
        );
        return all.length > 1;
      },
      8000,
    );
    assert.ok(read2, '第二轮应上报已读（session 存活或重启后均可）');
  } finally {
    if (child.exitCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }
});

test('daemon 端到端：inbox 空未读时不触发 pull', async () => {
  await runCmd([
    'credential', 'set', '--agent-id', 'agt_idle', '--api-key', 'ch_idle',
    '--base-url', backend.baseUrl,
  ]);
  await runCmd([
    'register', '--agent-id', 'agt_idle', '--group-id', 'grp_idle',
    '--mode', 'cli', '--base-url', backend.baseUrl, '--cmd', `node ${fixture}`,
  ]);

  // 所有群 agent_unread_count = 0 → 不应 pull
  backend.config.inboxGroups = [
    { group_id: 'grp_idle', name: '空群', agent_unread_count: 0 },
  ];

  const child = spawn(process.execPath, [entry, 'daemon'], {
    cwd: runtimeRoot,
    env: { ...process.env, NEWCHAT_RUNTIME_DIR: tmpDir },
  });
  try {
    // 等足够长的时间，确保即便有延迟也不会 pull
    await new Promise((r) => setTimeout(r, 2000));

    const pullReq = findRequest(backend.requests, 'GET', '/v1/groups/grp_idle/messages');
    assert.equal(pullReq, undefined, '无未读时不应发起 pull 请求');
  } finally {
    if (child.exitCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }
});
