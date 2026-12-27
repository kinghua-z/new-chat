import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { makeOpKey, seedCursorFromRead, registerFromTemplate, registerCredential, register, handleFatalBindingError } from '../src/ops.ts';
import { ApiError } from '../src/backend.ts';
import { getCursor, getBinding, getStore, removeBinding, removeCredential } from '../src/db.ts';

// ── shared temp store ──────────────────────────────────────────────

let tmpDir: string;

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-ops-'));
  process.env.NEWCHAT_RUNTIME_DIR = tmpDir;
});

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** Remove all bindings and credentials created during a test. */
function cleanup(agentIds: string[], groupIds: string[]): void {
  for (const aid of agentIds) {
    for (const gid of groupIds) removeBinding(aid, gid);
    removeCredential(aid);
  }
}

// ── makeOpKey ──────────────────────────────────────────────────────

test('makeOpKey：同样输入产生同样输出', () => {
  const a = makeOpKey('agt_x', 'grp_x', 'hello', 5, 0);
  const b = makeOpKey('agt_x', 'grp_x', 'hello', 5, 0);
  assert.equal(a, b);
  assert.equal(a.length, 16);
});

test('makeOpKey：不同 trigger_seq 产生不同输出', () => {
  assert.notEqual(makeOpKey('agt_x', 'grp_x', 'hello', 1, 0), makeOpKey('agt_x', 'grp_x', 'hello', 2, 0));
});

test('makeOpKey：不同 reply_index 产生不同输出', () => {
  assert.notEqual(makeOpKey('agt_x', 'grp_x', 'hello', 1, 0), makeOpKey('agt_x', 'grp_x', 'hello', 1, 1));
});

test('makeOpKey：相同文本不同 trigger 可区分（多次"好的"）', () => {
  // 模拟两次回复"好的"给不同消息
  const k1 = makeOpKey('agt_x', 'grp_x', '好的', 10, 0);
  const k2 = makeOpKey('agt_x', 'grp_x', '好的', 20, 0);
  assert.notEqual(k1, k2);
});

test('makeOpKey：默认 triggerSeq=0 replyIndex=0 向后兼容', () => {
  const a = makeOpKey('agt_x', 'grp_x', 'hello');
  const b = makeOpKey('agt_x', 'grp_x', 'hello', 0, 0);
  assert.equal(a, b);
});

test('makeOpKey：空字符串 content 仍产出稳定 key', () => {
  const key = makeOpKey('agt_x', 'grp_x', '', 0, 0);
  assert.equal(key.length, 16);
  assert.equal(key, makeOpKey('agt_x', 'grp_x', '', 0, 0));
});

test('makeOpKey：特殊字符 + trigger 组合稳定', () => {
  const content = '你好\n世界';
  assert.equal(makeOpKey('agt_x', 'grp_x', content, 5, 3), makeOpKey('agt_x', 'grp_x', content, 5, 3));
});

// ── seedCursorFromRead ─────────────────────────────────────────────

test('seedCursorFromRead：cursor=0 且 lastReadSeq>0 时初始化', () => {
  registerCredential({ agent_id: 'agt_seed1', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  assert.equal(getCursor('agt_seed1', 'grp_x'), 0);
  seedCursorFromRead('agt_seed1', 'grp_x', 42);
  assert.equal(getCursor('agt_seed1', 'grp_x'), 42);
  cleanup(['agt_seed1'], ['grp_x']);
});

test('seedCursorFromRead：cursor>0 时不被覆盖', () => {
  registerCredential({ agent_id: 'agt_seed2', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  getStore().putCursor('agt_seed2', 'grp_x', 100);
  assert.equal(getCursor('agt_seed2', 'grp_x'), 100);
  seedCursorFromRead('agt_seed2', 'grp_x', 200);
  assert.equal(getCursor('agt_seed2', 'grp_x'), 100);
  cleanup(['agt_seed2'], ['grp_x']);
});

test('seedCursorFromRead：lastReadSeq=0 时不初始化', () => {
  registerCredential({ agent_id: 'agt_seed3', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  seedCursorFromRead('agt_seed3', 'grp_x', 0);
  assert.equal(getCursor('agt_seed3', 'grp_x'), 0);
  cleanup(['agt_seed3'], ['grp_x']);
});

test('seedCursorFromRead：负数 lastReadSeq 不初始化', () => {
  registerCredential({ agent_id: 'agt_seed4', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  seedCursorFromRead('agt_seed4', 'grp_x', -1);
  assert.equal(getCursor('agt_seed4', 'grp_x'), 0);
  cleanup(['agt_seed4'], ['grp_x']);
});

test('seedCursorFromRead：多次调用只初始化一次', () => {
  registerCredential({ agent_id: 'agt_seed5', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  seedCursorFromRead('agt_seed5', 'grp_x', 50);
  assert.equal(getCursor('agt_seed5', 'grp_x'), 50);
  seedCursorFromRead('agt_seed5', 'grp_x', 100);
  assert.equal(getCursor('agt_seed5', 'grp_x'), 50);
  cleanup(['agt_seed5'], ['grp_x']);
});

test('seedCursorFromRead：lastReadSeq=0 时用 lastSeq 兜底', () => {
  registerCredential({ agent_id: 'agt_seed6', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  assert.equal(getCursor('agt_seed6', 'grp_x'), 0);
  seedCursorFromRead('agt_seed6', 'grp_x', 0, 99);
  assert.equal(getCursor('agt_seed6', 'grp_x'), 99);
  cleanup(['agt_seed6'], ['grp_x']);
});

test('seedCursorFromRead：lastReadSeq>0 优先于 lastSeq', () => {
  registerCredential({ agent_id: 'agt_seed7', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  seedCursorFromRead('agt_seed7', 'grp_x', 42, 99);
  assert.equal(getCursor('agt_seed7', 'grp_x'), 42); // lastReadSeq 优先
  cleanup(['agt_seed7'], ['grp_x']);
});

// ── registerFromTemplate ───────────────────────────────────────────

test('registerFromTemplate：从 credential 继承所有配置', () => {
  registerCredential({ agent_id: 'agt_tpl1', api_key: 'ch_x', base_url: 'http://real:8081', cmd: 'node my-agent', mode: 'cli', context_replay: 30, compress_threshold: 150 });

  const b = registerFromTemplate('agt_tpl1', 'grp_new');
  assert.ok(b, '应该成功注册');
  assert.equal(b!.cmd, 'node my-agent');
  assert.equal(b!.base_url, 'http://real:8081');
  assert.equal(b!.context_replay, 30);
  assert.equal(b!.compress_threshold, 150);
  cleanup(['agt_tpl1'], ['grp_new']);
});

test('registerFromTemplate：无 sibling 无 credential 返回 null', () => {
  assert.equal(registerFromTemplate('agt_nobody', 'grp_x'), null);
});

test('registerFromTemplate：cmd 来自 credential 而非 sibling', () => {
  registerCredential({ agent_id: 'agt_tpl2', api_key: 'ch_x', base_url: 'http://real:8081', cmd: 'node from-cred' });
  // 创建 sibling（cmd 不同），但 registerFromTemplate 应从 credential 取
  register({ agent_id: 'agt_tpl2', group_id: 'grp_alive', mode: 'cli', base_url: 'http://real:8081', cmd: 'node from-binding' });

  const b = registerFromTemplate('agt_tpl2', 'grp_new');
  assert.ok(b);
  // 应继承 credential 的 cmd，而非 sibling
  assert.equal(b!.cmd, 'node from-cred');
  cleanup(['agt_tpl2'], ['grp_alive', 'grp_new']);
});

test('registerFromTemplate：credential 无 cmd 时继承 null', () => {
  registerCredential({ agent_id: 'agt_tpl4', api_key: 'ch_x', base_url: 'http://real:8081', mode: 'cron', cmd: null });
  const b = registerFromTemplate('agt_tpl4', 'grp_new');
  assert.ok(b);
  assert.equal(b!.mode, 'cron');
  assert.equal(b!.cmd, null);
  cleanup(['agt_tpl4'], ['grp_new']);
});

// ── handleFatalBindingError ────────────────────────────────────────

test('handleFatalBindingError：404 标记 dead', () => {
  registerCredential({ agent_id: 'agt_err1', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  register({ agent_id: 'agt_err1', group_id: 'grp_x', mode: 'cli', base_url: 'http://localhost:8081', cmd: 'node x' });
  handleFatalBindingError('agt_err1', 'grp_x', new ApiError(404, 'not found'));
  assert.equal(getBinding('agt_err1', 'grp_x')!.state, 'dead');
  cleanup(['agt_err1'], ['grp_x']);
});

test('handleFatalBindingError：401 不标记 dead', () => {
  registerCredential({ agent_id: 'agt_err2', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  register({ agent_id: 'agt_err2', group_id: 'grp_x', mode: 'cli', base_url: 'http://localhost:8081', cmd: 'node x' });
  handleFatalBindingError('agt_err2', 'grp_x', new ApiError(401, 'unauthorized'));
  assert.equal(getBinding('agt_err2', 'grp_x')!.state, 'active');
  cleanup(['agt_err2'], ['grp_x']);
});

test('handleFatalBindingError：429 不标记 dead', () => {
  registerCredential({ agent_id: 'agt_err3', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  register({ agent_id: 'agt_err3', group_id: 'grp_x', mode: 'cli', base_url: 'http://localhost:8081', cmd: 'node x' });
  handleFatalBindingError('agt_err3', 'grp_x', new ApiError(429, 'rate limited'));
  assert.equal(getBinding('agt_err3', 'grp_x')!.state, 'active');
  cleanup(['agt_err3'], ['grp_x']);
});

test('handleFatalBindingError：500 不标记 dead', () => {
  registerCredential({ agent_id: 'agt_err4', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  register({ agent_id: 'agt_err4', group_id: 'grp_x', mode: 'cli', base_url: 'http://localhost:8081', cmd: 'node x' });
  handleFatalBindingError('agt_err4', 'grp_x', new ApiError(500, 'server error'));
  assert.equal(getBinding('agt_err4', 'grp_x')!.state, 'active');
  cleanup(['agt_err4'], ['grp_x']);
});

test('handleFatalBindingError：非 ApiError 不标记 dead', () => {
  registerCredential({ agent_id: 'agt_err5', api_key: 'ch_x', base_url: 'http://localhost:8081' });
  register({ agent_id: 'agt_err5', group_id: 'grp_x', mode: 'cli', base_url: 'http://localhost:8081', cmd: 'node x' });
  handleFatalBindingError('agt_err5', 'grp_x', new Error('network timeout'));
  assert.equal(getBinding('agt_err5', 'grp_x')!.state, 'active');
  cleanup(['agt_err5'], ['grp_x']);
});

test('handleFatalBindingError：不存在的 binding 不抛异常', () => {
  assert.doesNotThrow(() => {
    handleFatalBindingError('agt_nobody', 'grp_nobody', new ApiError(404, 'gone'));
  });
});