import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { register } from '../src/ops.ts';
import { getBinding, insertMessages, getSummary } from '../src/db.ts';
import { maybeCompress } from '../src/compress.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(__dirname, 'fixtures', 'agent.mjs');

let tmpDir: string;

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-compress-'));
  process.env.NEWCHAT_RUNTIME_DIR = tmpDir;
});

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeMsg(seq: number) {
  return { seq, id: `m${seq}`, payload: JSON.stringify({ seq }) };
}

test('maybeCompress：超过阈值时压缩并写摘要', async () => {
  register({
    agent_id: 'agt_c1', group_id: 'grp_c1', mode: 'cli',
    base_url: 'http://x', cmd: `node ${fixture}`, compress_threshold: 5,
  });
  insertMessages('grp_c1', [1, 2, 3, 4, 5, 6].map(makeMsg));

  const binding = getBinding('agt_c1', 'grp_c1')!;
  const changed = await maybeCompress(binding);

  assert.equal(changed, true);
  const sum = getSummary('grp_c1');
  assert.equal(sum.summary, '摘要');
  assert.ok(sum.upto_seq > 0);
});

test('maybeCompress：未超过阈值时不压缩', async () => {
  register({
    agent_id: 'agt_c2', group_id: 'grp_c2', mode: 'cli',
    base_url: 'http://x', cmd: `node ${fixture}`, compress_threshold: 100,
  });
  insertMessages('grp_c2', [1, 2, 3].map(makeMsg));

  const binding = getBinding('agt_c2', 'grp_c2')!;
  const changed = await maybeCompress(binding);

  assert.equal(changed, false);
  assert.equal(getSummary('grp_c2').summary, '');
});
