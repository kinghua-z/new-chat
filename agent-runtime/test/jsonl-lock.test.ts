import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { JsonlStore } from '../src/store/jsonl.ts';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newchat-store-'));
  process.env.NEWCHAT_RUNTIME_DIR = tmpDir;
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function lockDir(): string {
  return path.join(tmpDir, 'store', 'lock');
}

function pidFile(): string {
  return path.join(lockDir(), 'pid');
}

/** 一个确定已死掉的 PID：起一个立即退出的进程，返回其 pid。 */
function deadPid(): number {
  return spawnSync(process.execPath, ['-e', 'process.exit(0)']).pid!;
}

test('withLock 正常获取并释放，锁目录不残留', () => {
  const store = new JsonlStore();
  store.putCursor('agt_x', 'grp_x', 42);
  assert.equal(store.getCursor('agt_x', 'grp_x'), 42);
  assert.equal(fs.existsSync(lockDir()), false);
});

test('持有者已死（PID 探活）时残留锁被立即打破', () => {
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(pidFile(), String(deadPid()));

  const store = new JsonlStore();
  const t0 = Date.now();
  store.putCursor('agt_x', 'grp_x', 42);
  const elapsed = Date.now() - t0;

  assert.equal(store.getCursor('agt_x', 'grp_x'), 42);
  assert.ok(elapsed < 2000, `应通过 PID 探活立即打破，实际 ${elapsed}ms`);
  assert.equal(fs.existsSync(lockDir()), false);
});

test('持有者存活但持有过久（mtime 兜底）时残留锁被打破', () => {
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(pidFile(), String(process.pid)); // 存活的 pid
  const past = new Date(Date.now() - 30_000);
  fs.utimesSync(lockDir(), past, past); // 回拨 mtime，模拟持有 30s

  const store = new JsonlStore();
  store.putCursor('agt_x', 'grp_x', 42);

  assert.equal(store.getCursor('agt_x', 'grp_x'), 42);
  assert.equal(fs.existsSync(lockDir()), false);
});

test('存活持有者的锁被尊重（跨进程互斥，阻塞至释放）', async () => {
  const holderScript = `
    const fs = require('fs');
    const path = require('path');
    const lockDir = process.env.LOCK_DIR;
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(path.join(lockDir, 'pid'), String(process.pid));
    fs.writeFileSync(lockDir + '.ready', '1');
    setTimeout(() => {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }, 1200);
  `;
  const holder = spawn(process.execPath, ['--input-type=commonjs', '-e', holderScript], {
    env: { ...process.env, LOCK_DIR: lockDir() },
  });

  // 等待持有者就绪
  const ready = `${lockDir()}.ready`;
  const deadline = Date.now() + 2000;
  while (!fs.existsSync(ready) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(fs.existsSync(ready), true, '持有者应已就绪');

  const store = new JsonlStore();
  const t0 = Date.now();
  store.putCursor('agt_x', 'grp_x', 42);
  const elapsed = Date.now() - t0;

  assert.equal(store.getCursor('agt_x', 'grp_x'), 42);
  assert.ok(elapsed >= 500, `应阻塞到持有者释放，实际 ${elapsed}ms`);

  await new Promise((r) => holder.once('exit', r));
});
