import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function runtimeDir(): string {
  const dir = process.env.NEWCHAT_RUNTIME_DIR ?? path.join(os.homedir(), '.newchat');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function dbPath(): string {
  return path.join(runtimeDir(), 'runtime.db');
}

export function pidPath(): string {
  return path.join(runtimeDir(), 'daemon.pid');
}

export function logPath(): string {
  return path.join(runtimeDir(), 'daemon.log');
}

export function tokensDir(): string {
  const dir = path.join(runtimeDir(), 'tokens');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
