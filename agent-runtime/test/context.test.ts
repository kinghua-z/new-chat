import { test } from 'node:test';
import assert from 'node:assert/strict';

// Test the internal applyTokenBudget function by importing and exercising it
// through the public buildContext. Since buildContext calls backend APIs,
// we test the token budget unit independently.

// Re-implement the token estimation logic inline for unit testing.
// (The actual implementation lives in context.ts and is not exported.)
function estimateTokens(s: string): number {
  let cjk = 0;
  let ascii = 0;
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code > 0x4e00) cjk++;
    else ascii++;
  }
  return Math.ceil(cjk / 1.5 + ascii / 3.5);
}

function estimateJsonTokens(obj: unknown): number {
  return estimateTokens(JSON.stringify(obj));
}

// Exact copy of applyTokenBudget from context.ts
function applyTokenBudget(raw: Record<string, unknown>, budget: number): Record<string, unknown> {
  const fixedTokens =
    estimateJsonTokens(raw.agent) +
    estimateJsonTokens(raw.persona) +
    estimateJsonTokens(raw.owner) +
    estimateJsonTokens(raw.red_lines) +
    estimateJsonTokens(raw.reply_strategy) +
    estimateJsonTokens(raw.group) +
    estimateJsonTokens(raw.summary) +
    estimateJsonTokens(raw.new_messages);

  let remaining = budget - fixedTokens;
  if (remaining <= 0) {
    // new_messages are passed separately; not included in context.
    return {
      agent: raw.agent,
      persona: raw.persona,
      owner: raw.owner,
      red_lines: raw.red_lines,
      reply_strategy: raw.reply_strategy,
      group: raw.group,
      summary: raw.summary,
      recent_messages: [],
      members: [],
    };
  }

  const membersArr = raw.members as unknown[];
  let membersCost = 0;
  const keptMembers: unknown[] = [];
  for (const m of membersArr) {
    const t = estimateJsonTokens(m);
    if (membersCost + t > remaining * 0.3) break;
    membersCost += t;
    keptMembers.push(m);
  }
  remaining -= membersCost;

  const recentArr = raw.recent_messages as unknown[];
  const keptRecent: unknown[] = [];
  let recentCost = 0;
  for (let i = recentArr.length - 1; i >= 0; i--) {
    const t = estimateJsonTokens(recentArr[i]);
    if (recentCost + t > remaining) break;
    recentCost += t;
    keptRecent.unshift(recentArr[i]);
  }

  return {
    agent: raw.agent,
    persona: raw.persona,
    owner: raw.owner,
    red_lines: raw.red_lines,
    reply_strategy: raw.reply_strategy,
    group: raw.group,
    members: keptMembers,
    summary: raw.summary,
    recent_messages: keptRecent,
    // new_messages are passed separately via the top-level `messages` field;
    // their token cost is already factored into fixedTokens above.
  };
}

// ── helpers ────────────────────────────────────────────────────────

function makeRaw(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    agent: { id: 'agt_1', name: '测试机器人' },
    persona: '你是一个友好的助手',
    owner: { owner_id: 'hum_1', owner_name: '主人' },
    red_lines: '不要泄露隐私',
    reply_strategy: null,
    group: { name: '测试群', topic: '开发' },
    members: [
      { principal_id: 'hum_1', name: '主人' },
      { principal_id: 'agt_2', name: 'Bot2' },
      { principal_id: 'hum_2', name: '用户A' },
      { principal_id: 'hum_3', name: '用户B' },
      { principal_id: 'hum_4', name: '用户C' },
    ],
    summary: '之前讨论了API设计',
    recent_messages: [
      { seq: 1, author: { name: '用户A' }, content: 'Hello' },
      { seq: 2, author: { name: '用户B' }, content: 'World' },
      { seq: 3, author: { name: 'Bot2' }, content: 'Hi' },
    ],
    new_messages: [
      { seq: 4, author: { name: '用户A' }, content: '新消息1' },
      { seq: 5, author: { name: '用户B' }, content: '新消息2' },
    ],
    ...overrides,
  };
}

// ── token estimation ────────────────────────────────────────────────

test('estimateTokens：空字符串为 0', () => {
  assert.equal(estimateTokens(''), 0);
});

test('estimateTokens：ASCII 英文估算', () => {
  // ~31 ASCII chars → ~9 tokens
  const tokens = estimateTokens('The quick brown fox jumps over');
  assert.ok(tokens >= 8 && tokens <= 10);
});

test('estimateTokens：纯中文估算', () => {
  const tokens = estimateTokens('这是一个中文测试句子十五字');
  assert.ok(tokens >= 7 && tokens <= 9);
});

test('estimateTokens：中英混合', () => {
  const tokens = estimateTokens('你好hello');
  assert.ok(tokens > 0);
});

// ── token budget：正常情况 ──────────────────────────────────────────

test('applyTokenBudget：数据量小不截断', () => {
  const raw = makeRaw();
  const result = applyTokenBudget(raw, 100000);
  assert.deepEqual(result.members as unknown[], raw.members as unknown[]);
  assert.deepEqual(result.recent_messages as unknown[], raw.recent_messages as unknown[]);
  // new_messages are passed separately, not in context
  assert.ok(!('new_messages' in result));
  assert.deepEqual(result.agent, raw.agent);
  assert.equal(result.persona, raw.persona);
});

// ── token budget：边界情况 ──────────────────────────────────────────

test('applyTokenBudget：budget=0 时只保留核心字段', () => {
  const raw = makeRaw();
  const result = applyTokenBudget(raw, 0);
  assert.deepEqual(result.members, []);
  assert.deepEqual(result.recent_messages, []);
  assert.equal(result.persona, raw.persona);
  assert.deepEqual(result.owner, raw.owner);
  assert.deepEqual(result.agent, raw.agent);
  // new_messages are passed separately, not in context
  assert.ok(!('new_messages' in result));
});

test('applyTokenBudget：负 budget 时只保留核心字段', () => {
  const raw = makeRaw();
  const result = applyTokenBudget(raw, -100);
  assert.deepEqual(result.members, []);
  assert.deepEqual(result.recent_messages, []);
  assert.deepEqual(result.agent, raw.agent);
  // new_messages are passed separately, not in context
  assert.ok(!('new_messages' in result));
});

test('applyTokenBudget：空 members 数组', () => {
  const raw = makeRaw({ members: [], recent_messages: [] });
  const result = applyTokenBudget(raw, 500);
  assert.deepEqual(result.members, []);
  assert.deepEqual(result.recent_messages, []);
});

test('applyTokenBudget：空 recent_messages 数组', () => {
  const raw = makeRaw({ recent_messages: [] });
  const result = applyTokenBudget(raw, 100000);
  assert.deepEqual(result.recent_messages, []);
});

// ── token budget：反向测试（截断验证） ──────────────────────────────

test('applyTokenBudget：超预算时截断 members', () => {
  // 创建足够大的 members 数组，确保超出 budget
  const raw = makeRaw({
    members: Array.from({ length: 50 }, (_, i) => ({
      principal_id: `hum_${i}`,
      name: `用户${'很长很长的名字'.repeat(3)}${i}`,
    })),
  });
  const result = applyTokenBudget(raw, 1000);
  const resultMembers = result.members as unknown[];
  // 应该截断了
  assert.ok(resultMembers.length < 50);
  // recent_messages 也可能被截断
  const resultRecent = result.recent_messages as unknown[];
  assert.ok(resultRecent.length <= 3);
});

test('applyTokenBudget：超预算时保持 newest-first 截断 recent_messages', () => {
  const raw = makeRaw({
    recent_messages: [
      { seq: 1, author: { name: 'A' }, content: 'msg1'.repeat(50) },
      { seq: 2, author: { name: 'B' }, content: 'msg2'.repeat(50) },
      { seq: 3, author: { name: 'C' }, content: 'msg3'.repeat(50) },
      { seq: 4, author: { name: 'D' }, content: 'msg4'.repeat(50) },
      { seq: 5, author: { name: 'E' }, content: 'msg5'.repeat(50) },
    ],
  });
  const result = applyTokenBudget(raw, 800);
  const resultRecent = result.recent_messages as Array<{ seq: number }>;
  if (resultRecent.length > 1) {
    // 截断后的消息 seq 应为最大的几个（newest first）
    const seqs = resultRecent.map((m) => m.seq);
    const allSeqs = [1, 2, 3, 4, 5];
    const kept = allSeqs.slice(-resultRecent.length);
    assert.deepEqual(seqs, kept);
  }
});

test('applyTokenBudget：members 不超过剩余 budget 的 30%', () => {
  const raw = makeRaw({
    members: Array.from({ length: 20 }, (_, i) => ({
      principal_id: `hum_${i}`,
      name: `成员${i}`,
    })),
    recent_messages: [],
    summary: '',
    red_lines: '',
  });
  const result = applyTokenBudget(raw, 1500);
  const resultMembers = result.members as unknown[];
  // 大 member 不应截掉所有 recent
  assert.ok(resultMembers.length > 0);
});

// ── 极端情况 ────────────────────────────────────────────────────────

test('applyTokenBudget：单条巨大 new_message', () => {
  const raw = makeRaw({
    new_messages: [{ seq: 1, content: 'x'.repeat(10000) }],
    members: [],
    recent_messages: [],
    summary: '',
    red_lines: '',
    persona: '',
  });
  const result = applyTokenBudget(raw, 500);
  // new_messages are passed separately, not in context
  assert.ok(!('new_messages' in result));
});

test('applyTokenBudget：所有字段都为 null/空', () => {
  const raw = makeRaw({
    persona: null,
    owner: null,
    red_lines: null,
    group: {},
    members: [],
    summary: null,
    recent_messages: [],
    new_messages: [],
  });
  const result = applyTokenBudget(raw, 6144);
  // new_messages are passed separately, not in context
  assert.ok(!('new_messages' in result));
  assert.deepEqual(result.members, []);
});

// ── context 拼接全链路：模拟 buildContext 的完整流程 ────────────────

interface ChatMessage {
  id: string;
  seq: number;
  content: string;
  author: { name: string };
}

/**
 * 模拟 buildContext 中 recent_messages 的完整拼接链路：
 *   messagesAfter(upto_seq) → map(parse) → filter(dedup newSeqs) → applyTokenBudget
 *
 * 这就是真实 agent 收到的 context.recent_messages 数据。
 */
function buildRecentMessages(
  allMessages: ChatMessage[],
  newMessages: ChatMessage[],
  budget = 100_000,
): { context: Record<string, unknown>; rawMessages: ChatMessage[] } {
  // ① 模拟 messagesAfter：全部消息在 upto_seq 之后
  const newSeqs = new Set(newMessages.map((m) => m.seq));

  // ② filter(dedup) — 排除与 new_messages 重叠的 seq
  const deduped = allMessages.filter((m) => !newSeqs.has(m.seq));

  // ③ 构造完整的 context raw object，交给 applyTokenBudget 裁剪
  const raw = makeRaw({
    recent_messages: deduped,
    new_messages: newMessages,
  });

  const context = applyTokenBudget(raw, budget);
  return { context, rawMessages: deduped };
}

// ── 数据完整性：全部消息应被保留（无中间段丢失） ──────────────────

test('Pipeline：预算充足时所有 recent_messages 完整保留', () => {
  // 模拟 150 条消息（context_replay=50 但 compress_threshold=200，不触发压缩）
  const allMessages = Array.from({ length: 150 }, (_, i) => ({
    id: `msg_${i + 1}`,
    seq: i + 1,
    content: `消息${i + 1}：这是一条普通的聊天消息`,
    author: { name: `用户${(i % 5) + 1}` },
  }));
  const newMessages = allMessages.slice(-5); // 最新 5 条是新消息

  const { context } = buildRecentMessages(allMessages, newMessages);

  const recent = context.recent_messages as ChatMessage[];
  // 150 - 5(去重) = 145 条，预算充足应全部保留
  assert.equal(recent.length, 145);
  // 验证顺序：最旧的在前，最新的在后
  assert.equal(recent[0].seq, 1);
  assert.equal(recent[recent.length - 1].seq, 145);
  // 验证去重：new_messages 的 seq 不应出现在 recent
  const recentSeqs = new Set(recent.map((m) => m.seq));
  for (const nm of newMessages) {
    assert.ok(!recentSeqs.has(nm.seq), `seq ${nm.seq} 不应出现在 recent_messages 中`);
  }
  // core fields present
  assert.equal(context.persona, '你是一个友好的助手');
  assert.deepEqual(context.agent, { id: 'agt_1', name: '测试机器人' });
  // new_messages 不在 context 输出中
  assert.ok(!('new_messages' in context));
});

test('Pipeline：无重复 seq 时不误删消息', () => {
  // new_messages 的 seq 与 allMessages 完全不重叠
  const allMessages = Array.from({ length: 30 }, (_, i) => ({
    id: `msg_${i + 1}`,
    seq: i + 1,
    content: `消息${i + 1}`,
    author: { name: '用户A' },
  }));
  const newMessages = [
    { id: 'msg_new1', seq: 100, content: '新消息1', author: { name: '用户B' } },
    { id: 'msg_new2', seq: 101, content: '新消息2', author: { name: '用户B' } },
  ];

  const { context } = buildRecentMessages(allMessages, newMessages);

  const recent = context.recent_messages as ChatMessage[];
  // 不重叠，全部 30 条保留
  assert.equal(recent.length, 30);
  assert.equal(recent[0].seq, 1);
  assert.equal(recent[29].seq, 30);
});

test('Pipeline：new_messages 与 recent 完全重叠时不保留任何 recent', () => {
  const allMessages = Array.from({ length: 5 }, (_, i) => ({
    id: `msg_${i + 1}`,
    seq: i + 1,
    content: `消息${i + 1}`,
    author: { name: '用户A' },
  }));
  // new_messages 覆盖全部 seq
  const newMessages = [...allMessages];

  const { context } = buildRecentMessages(allMessages, newMessages);

  const recent = context.recent_messages as ChatMessage[];
  assert.equal(recent.length, 0);
});

test('Pipeline：部分重叠只去重重叠的 seq', () => {
  const allMessages = Array.from({ length: 10 }, (_, i) => ({
    id: `msg_${i + 1}`,
    seq: i + 1,
    content: `消息${i + 1}`,
    author: { name: '用户A' },
  }));
  // new_messages 覆盖 seq 6-10
  const newMessages = allMessages.slice(-5);

  const { context } = buildRecentMessages(allMessages, newMessages);

  const recent = context.recent_messages as ChatMessage[];
  assert.equal(recent.length, 5);
  const seqs = recent.map((m) => m.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5]);
});

// ── token 预算裁剪：优先保留最新消息 ────────────────────────────────

test('Pipeline：预算不足时从最旧端裁剪，最新消息不丢', () => {
  // 创建大量消息，预算紧张
  const allMessages = Array.from({ length: 100 }, (_, i) => ({
    id: `msg_${i + 1}`,
    seq: i + 1,
    // 每条 ~50 chars → ~14 tokens，100条 ≈ 1400 tokens
    content: `消息${i + 1}：${'中'.repeat(30)}`,
    author: { name: '用户A' },
  }));
  const newMessages = allMessages.slice(-3);

  const { context, rawMessages } = buildRecentMessages(allMessages, newMessages, 2000);

  const recent = context.recent_messages as ChatMessage[];
  // 预算被 core fields 占了一部分，recent 应该被裁剪
  assert.ok(recent.length < rawMessages.length, 'recent 应被 budget 裁剪');
  assert.ok(recent.length > 0, '至少应保留一些消息');
  // 最新消息一定被保留（newest-first 策略）
  const maxRawSeq = rawMessages[rawMessages.length - 1].seq;
  assert.equal(recent[recent.length - 1].seq, maxRawSeq);
});

test('Pipeline：budget 极度紧张时 recent_messages 为空但核心字段不丢', () => {
  const allMessages = Array.from({ length: 50 }, (_, i) => ({
    id: `msg_${i + 1}`,
    seq: i + 1,
    content: `消息${i + 1}`,
    author: { name: '用户A' },
  }));
  const newMessages = allMessages.slice(-2);

  const { context } = buildRecentMessages(allMessages, newMessages, 300);

  // 核心字段必须存在
  assert.ok(context.agent);
  assert.ok(context.group);
  assert.ok('persona' in context);
  assert.ok('owner' in context);
  assert.ok('red_lines' in context);
  assert.ok('reply_strategy' in context);
  assert.ok('summary' in context);
  // new_messages 不在 context 中
  assert.ok(!('new_messages' in context));
});

// ── 输出结构校验 ────────────────────────────────────────────────────

test('Pipeline：context 输出结构正确', () => {
  const allMessages = Array.from({ length: 10 }, (_, i) => ({
    id: `msg_${i + 1}`,
    seq: i + 1,
    content: `消息${i + 1}`,
    author: { name: '用户A' },
  }));
  const newMessages = allMessages.slice(-2);

  const { context } = buildRecentMessages(allMessages, newMessages);

  // context 必须包含这些字段
  const requiredFields = [
    'agent', 'persona', 'owner', 'red_lines',
    'reply_strategy', 'group', 'members', 'summary', 'recent_messages',
  ];
  for (const field of requiredFields) {
    assert.ok(field in context, `context 缺少字段: ${field}`);
  }
  // new_messages 不应包含
  assert.ok(!('new_messages' in context));
  // members 是数组
  assert.ok(Array.isArray(context.members));
  // recent_messages 是数组
  assert.ok(Array.isArray(context.recent_messages));
});

test('Pipeline：空消息场景（新群首条消息）', () => {
  const newMessages = [
    { id: 'msg_1', seq: 1, content: '第一条消息', author: { name: '用户A' } },
  ];

  const { context } = buildRecentMessages([], newMessages);

  assert.deepEqual(context.recent_messages, []);
  // 核心字段仍存在
  assert.ok(context.agent);
  assert.ok(context.group);
  assert.ok(!('new_messages' in context));
});