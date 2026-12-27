import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { JsonlStore } from '../src/store/jsonl.ts';
import { SqliteStore } from '../src/store/sqlite.ts';
import type { Store, BindingInput } from '../src/store/types.ts';

function withFreshStore<T>(makeStore: () => Store, fn: (store: Store) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-store-'));
  process.env.NEWCHAT_RUNTIME_DIR = dir;
  try {
    return fn(makeStore());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function binding(over: Partial<BindingInput> = {}): BindingInput {
  return {
    agent_id: 'agt_x',
    group_id: 'grp_x',
    mode: 'cron',
    base_url: 'http://localhost:8081',
    cmd: null,
    context_replay: 50,
    compress_threshold: 200,
    ...over,
  };
}

function storeContract(name: string, makeStore: () => Store): void {
  test(`${name}：绑定 CRUD、upsert 与过滤`, () => {
    withFreshStore(makeStore, (s) => {
      s.putBinding(binding());
      s.putBinding(binding({ agent_id: 'agt_x', group_id: 'grp_y', mode: 'cli', cmd: 'node x' }));
      s.putBinding(binding({ agent_id: 'agt_z', group_id: 'grp_x' }));

      const b = s.getBinding('agt_x', 'grp_x');
      assert.ok(b);
      assert.equal(b!.state, 'active');
      assert.equal(b!.mode, 'cron');

      assert.equal(s.listBindings({ mode: 'cli' }).length, 1);
      assert.equal(s.listBindings({ groupId: 'grp_x' }).length, 2);
      assert.equal(s.listBindings({ activeOnly: false }).length, 3);

      // upsert：同 key 更新非关键字段
      s.putBinding(binding({ mode: 'cli', cmd: 'node y' }));
      const updated = s.getBinding('agt_x', 'grp_x')!;
      assert.equal(updated.mode, 'cli');
      assert.equal(updated.cmd, 'node y');

      s.markBindingDead('agt_x', 'grp_x');
      assert.equal(s.getBinding('agt_x', 'grp_x')!.state, 'dead');
      assert.equal(s.listBindings().length, 2); // 默认 activeOnly，排除 dead

      s.deleteBinding('agt_z', 'grp_x');
      assert.equal(s.getBinding('agt_z', 'grp_x'), null);
    });
  });

  test(`${name}：credentials CRUD（一个 agent 一个全局 api_key）`, () => {
    withFreshStore(makeStore, (s) => {
      assert.equal(s.getCredential('agt_x'), null);
      s.putCredential({ agent_id: 'agt_x', api_key: 'ch_1', base_url: 'http://a' });
      s.putCredential({ agent_id: 'agt_y', api_key: 'ch_2', base_url: 'http://a' });
      assert.equal(s.getCredential('agt_x')!.api_key, 'ch_1');
      // upsert：同 agent 覆盖 api_key/base_url
      s.putCredential({ agent_id: 'agt_x', api_key: 'ch_1b', base_url: 'http://b' });
      const c = s.getCredential('agt_x')!;
      assert.equal(c.api_key, 'ch_1b');
      assert.equal(c.base_url, 'http://b');
      s.deleteCredential('agt_x');
      assert.equal(s.getCredential('agt_x'), null);
      assert.equal(s.getCredential('agt_y')!.api_key, 'ch_2');
    });
  });

  test(`${name}：游标单调递增`, () => {
    withFreshStore(makeStore, (s) => {
      assert.equal(s.getCursor('agt_x', 'grp_x'), 0);
      s.putCursor('agt_x', 'grp_x', 10);
      s.putCursor('agt_x', 'grp_x', 5); // 不回退
      assert.equal(s.getCursor('agt_x', 'grp_x'), 10);
      s.deleteCursor('agt_x', 'grp_x');
      assert.equal(s.getCursor('agt_x', 'grp_x'), 0);
    });
  });

  test(`${name}：消息插入去重、分页、统计`, () => {
    withFreshStore(makeStore, (s) => {
      const m = (seq: number) => ({ seq, id: `m${seq}`, payload: JSON.stringify({ seq }) });
      assert.equal(s.insertMessages('grp_x', [m(1), m(2), m(3)]), 3);
      assert.equal(s.insertMessages('grp_x', [m(3), m(4)]), 1); // seq 3 去重

      assert.deepEqual(s.messagesAfter('grp_x', 1, 2).map((r) => r.seq), [2, 3]);
      assert.equal(s.countMessagesAfter('grp_x', 2), 2); // seq 3, 4
    });
  });

  test(`${name}：压缩删除已消费消息`, () => {
    withFreshStore(makeStore, (s) => {
      const m = (seq: number) => ({ seq, id: `m${seq}`, payload: JSON.stringify({ seq }) });
      s.insertMessages('grp_x', [m(1), m(2), m(3)]);
      s.compactMessages('grp_x', 2);
      assert.deepEqual(s.messagesAfter('grp_x', 0).map((r) => r.seq), [3]);
    });
  });

  test(`${name}：摘要读写（upto_seq 不回退）`, () => {
    withFreshStore(makeStore, (s) => {
      assert.deepEqual(s.getSummary('grp_x'), { upto_seq: 0, summary: '' });
      s.putSummary('grp_x', 5, '摘要A');
      s.putSummary('grp_x', 3, '摘要B');
      const sum = s.getSummary('grp_x');
      assert.equal(sum.upto_seq, 5);
      assert.equal(sum.summary, '摘要B');
    });
  });

  test(`${name}：孤儿清理`, () => {
    withFreshStore(makeStore, (s) => {
      const m = (seq: number) => ({ seq, id: `m${seq}`, payload: JSON.stringify({ seq }) });
      s.putBinding(binding());
      s.putCursor('agt_x', 'grp_x', 7);
      s.insertMessages('grp_x', [m(1)]);
      s.putSummary('grp_x', 1, 'x');
      // 无绑定的孤儿数据
      s.putCursor('agt_orphan', 'grp_orphan', 9);
      s.insertMessages('grp_orphan', [m(2)]);
      s.putSummary('grp_orphan', 2, 'y');

      s.removeOrphans();

      assert.equal(s.getCursor('agt_x', 'grp_x'), 7);
      assert.equal(s.getCursor('agt_orphan', 'grp_orphan'), 0);
      assert.equal(s.messagesAfter('grp_orphan', 0).length, 0);
      assert.deepEqual(s.getSummary('grp_orphan'), { upto_seq: 0, summary: '' });
    });
  });

  test(`${name}：过期绑定清理不误删活跃绑定`, () => {
    withFreshStore(makeStore, (s) => {
      s.putBinding(binding());
      s.putBinding(binding({ agent_id: 'agt_dead', group_id: 'grp_dead' }));
      s.markBindingDead('agt_dead', 'grp_dead');
      s.purgeDeadBindings(0);
      assert.equal(s.getBinding('agt_x', 'grp_x')!.state, 'active');
    });
  });
}

storeContract('jsonl', () => new JsonlStore());
storeContract('sqlite', () => new SqliteStore());

// ── listCredentials ────────────────────────────────────────────────

function listCredsTest(name: string, makeStore: () => Store): void {
  test(`${name}：listCredentials 返回所有已注册 credential`, () => {
    withFreshStore(makeStore, (s) => {
      assert.deepEqual(s.listCredentials(), []);
      s.putCredential({ agent_id: 'agt_a', api_key: 'ch_a', base_url: 'http://a' });
      s.putCredential({ agent_id: 'agt_b', api_key: 'ch_b', base_url: 'http://b' });
      const creds = s.listCredentials();
      assert.equal(creds.length, 2);
      const ids = creds.map((c) => c.agent_id).sort();
      assert.deepEqual(ids, ['agt_a', 'agt_b']);
    });
  });

  test(`${name}：listCredentials 删除后不再返回`, () => {
    withFreshStore(makeStore, (s) => {
      s.putCredential({ agent_id: 'agt_x', api_key: 'ch_x', base_url: 'http://x' });
      assert.equal(s.listCredentials().length, 1);
      s.deleteCredential('agt_x');
      assert.equal(s.listCredentials().length, 0);
    });
  });

  test(`${name}：listCredentials upsert 不产生重复`, () => {
    withFreshStore(makeStore, (s) => {
      s.putCredential({ agent_id: 'agt_x', api_key: 'ch_1', base_url: 'http://a' });
      s.putCredential({ agent_id: 'agt_x', api_key: 'ch_2', base_url: 'http://b' });
      const creds = s.listCredentials();
      assert.equal(creds.length, 1);
      assert.equal(creds[0].api_key, 'ch_2');
    });
  });
}

listCredsTest('jsonl', () => new JsonlStore());
listCredsTest('sqlite', () => new SqliteStore());

// ── JSONL 二分查找 ─────────────────────────────────────────────────

test('jsonl messagesAfter：二分查找边界 - 空 store 返回 []', () => {
  withFreshStore(() => new JsonlStore(), (s) => {
    assert.deepEqual(s.messagesAfter('grp_x', 0), []);
    assert.deepEqual(s.messagesAfter('grp_x', 100), []);
  });
});

test('jsonl messagesAfter：二分查找边界 - 单条消息', () => {
  withFreshStore(() => new JsonlStore(), (s) => {
    const m = (seq: number) => ({ seq, id: `m${seq}`, payload: JSON.stringify({ seq }) });
    s.insertMessages('grp_x', [m(1)]);
    assert.deepEqual(s.messagesAfter('grp_x', 0).map((r) => r.seq), [1]);
    assert.deepEqual(s.messagesAfter('grp_x', 1), []);
    assert.deepEqual(s.messagesAfter('grp_x', 2), []);
  });
});

test('jsonl messagesAfter：二分查找 - afterSeq 在中间', () => {
  withFreshStore(() => new JsonlStore(), (s) => {
    const m = (seq: number) => ({ seq, id: `m${seq}`, payload: JSON.stringify({ seq }) });
    s.insertMessages('grp_x', [m(1), m(3), m(5), m(7), m(9)]);
    assert.deepEqual(s.messagesAfter('grp_x', 3).map((r) => r.seq), [5, 7, 9]);
    assert.deepEqual(s.messagesAfter('grp_x', 0).map((r) => r.seq), [1, 3, 5, 7, 9]);
    assert.deepEqual(s.messagesAfter('grp_x', 10), []);
  });
});

test('jsonl messagesAfter：二分查找 - afterSeq 在间隙', () => {
  withFreshStore(() => new JsonlStore(), (s) => {
    const m = (seq: number) => ({ seq, id: `m${seq}`, payload: JSON.stringify({ seq }) });
    s.insertMessages('grp_x', [m(2), m(4), m(6)]);
    // afterSeq=3 应该返回 seq 4,6（第一个 >3 的是 4）
    assert.deepEqual(s.messagesAfter('grp_x', 3).map((r) => r.seq), [4, 6]);
    assert.deepEqual(s.messagesAfter('grp_x', 2).map((r) => r.seq), [4, 6]);
    assert.deepEqual(s.messagesAfter('grp_x', 1).map((r) => r.seq), [2, 4, 6]);
  });
});

test('jsonl messagesAfter：二分查找 - limit 截断', () => {
  withFreshStore(() => new JsonlStore(), (s) => {
    const m = (seq: number) => ({ seq, id: `m${seq}`, payload: JSON.stringify({ seq }) });
    s.insertMessages('grp_x', [m(1), m(2), m(3), m(4), m(5)]);
    assert.equal(s.messagesAfter('grp_x', 0, 2).length, 2);
    assert.deepEqual(s.messagesAfter('grp_x', 0, 2).map((r) => r.seq), [1, 2]);
    assert.deepEqual(s.messagesAfter('grp_x', 2, 2).map((r) => r.seq), [3, 4]);
  });
});

test('jsonl messagesAfter：向后兼容 - limit 超出范围', () => {
  withFreshStore(() => new JsonlStore(), (s) => {
    const m = (seq: number) => ({ seq, id: `m${seq}`, payload: JSON.stringify({ seq }) });
    s.insertMessages('grp_x', [m(1), m(2)]);
    assert.equal(s.messagesAfter('grp_x', 0, 100).length, 2);
  });
});
