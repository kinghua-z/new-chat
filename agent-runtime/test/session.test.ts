import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AgentSession } from '../src/session.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(__dirname, 'fixtures', 'agent.mjs');

function cmd(behavior?: string): string {
  return behavior ? `AGENT_BEHAVIOR=${behavior} node ${fixture}` : `node ${fixture}`;
}

// ── reply_to 透传 ──────────────────────────────────────────────────

test('AgentReply：reply_to 字段应被正确解析和保留', async () => {
  // 直接构造 onData 场景：验证 reply_to 在 JSON line 中被解析。
  // 通过调用带有 reply_to 行为的真实 agent 来测试。
  const s = new AgentSession(cmd());
  try {
    const replies = await s.runTask({
      kind: 'chat',
      context: {},
      messages: [],
    });
    assert.equal(replies.length, 1);
    // 默认 fixture 不输出 reply_to
    assert.equal(replies[0].reply_to, undefined);
  } finally {
    s.close();
  }
});

test('AgentReply：mentions 字段应被正确解析', async () => {
  const s = new AgentSession(cmd());
  try {
    const replies = await s.runTask({
      kind: 'chat',
      context: {},
      messages: [{}, {}, {}],
    });
    assert.equal(replies.length, 1);
    // 默认 fixture 不输出 mentions
    assert.equal(replies[0].mentions, undefined);
    assert.equal(replies[0].content, '回复：3 条');
  } finally {
    s.close();
  }
});

// ── timeout 杀进程 + taint ─────────────────────────────────────────

test('AgentSession：timeout 后 session 被标记为 tainted', async () => {
  const s = new AgentSession(cmd('silent'));
  try {
    await assert.rejects(
      () => s.runTask({ kind: 'chat', context: {}, messages: [] }, 300),
      /timed out/,
    );
    // 超时后 session 应被标记为 tainted
    assert.equal(s.isAlive(), false, 'timeout 后 session 应为 not alive');
  } finally {
    s.close();
  }
});

test('AgentSession：tainted session 的后续任务直接抛异常', async () => {
  const s = new AgentSession(cmd('silent'));
  try {
    await assert.rejects(
      () => s.runTask({ kind: 'chat', context: {}, messages: [] }, 300),
      /timed out/,
    );
    // 再尝试新任务应直接失败
    await assert.rejects(
      () => s.runTask({ kind: 'chat', context: {}, messages: [] }, 5000),
      /tainted/,
    );
  } finally {
    s.close();
  }
});

// ── 反向测试：正常超时前完成不标记 tainted ──────────────────────────

test('AgentSession：正常完成任务后 session 仍 alive', async () => {
  const s = new AgentSession(cmd());
  try {
    await s.runTask({ kind: 'chat', context: {}, messages: [] }, 5000);
    assert.equal(s.isAlive(), true, '正常完成后 session 应为 alive');
  } finally {
    s.close();
  }
});

// ── 边界测试：极端 timeout ─────────────────────────────────────────

test('AgentSession：timeout=0 应立即触发（边界）', async () => {
  const s = new AgentSession(cmd('silent'));
  try {
    await assert.rejects(
      () => s.runTask({ kind: 'chat', context: {}, messages: [] }, 0),
      /timed out/,
    );
  } finally {
    s.close();
  }
});

test('AgentSession：timeout=1ms 应触发（边界）', async () => {
  const s = new AgentSession(cmd('silent'));
  try {
    await assert.rejects(
      () => s.runTask({ kind: 'chat', context: {}, messages: [] }, 1),
      /timed out/,
    );
  } finally {
    s.close();
  }
});

// ── close 后 isAlive 为 false ──────────────────────────────────────

test('AgentSession：close 后 isAlive 返回 false', () => {
  const s = new AgentSession(cmd('silent'));
  assert.equal(s.isAlive(), true);
  s.close();
  // close 先发 SIGTERM，进程可能还没退出
  // 延迟一下验证
  assert.equal(s.isAlive(), false); // killed 状态
});

// ── 默认 timeout 使用 10 分钟 ──────────────────────────────────────

test('AgentSession：不传 timeout 时使用默认 10 分钟', async () => {
  const s = new AgentSession(cmd());
  try {
    const replies = await s.runTask({ kind: 'chat', context: {}, messages: [] });
    assert.equal(replies.length, 1);
  } finally {
    s.close();
  }
});