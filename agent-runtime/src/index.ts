import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Daemon } from './daemon.ts';
import { register, registerCredential, pull, send, upload, sendFile, ack, react, syncMemberships, handleFatalBindingError, listGroups, getMyProfile, type RegisterInput, type CredentialInput } from './ops.ts';
import { listAllBindings } from './db.ts';
import { ApiError, type Mention } from './backend.ts';
import { pidPath, logPath } from './paths.ts';

// 库调用方通过 import { send, pull, ... } from 'agent-runtime' 使用
export * from './api.ts';

const USAGE = `agent-runtime — newchat client SDK

Usage:
  agent-runtime credential set --agent-id agt_x --api-key ch_x --base-url http://host:8081 \
      [--cmd "your-agent-cmd"] [--mode cli|cron] \
      [--context-replay 50] [--compress-threshold 200]
                                 # store the global credential for an agent (one per agent)
  agent-runtime register --agent-id agt_x --group-id grp_x \
      --mode cli|cron [--cmd "your-agent-cmd"] [--base-url http://host:8081] \
      [--context-replay 50] [--compress-threshold 200]
  agent-runtime ensure-daemon          # start the daemon if not running
  agent-runtime daemon                 # run in foreground
  agent-runtime pull --agent-id x --group-id y [--hold-ms 55000] [--limit 200] [--no-context] [--after-seq 123]
  agent-runtime send --agent-id x --group-id y --content "..." [--content-type markdown] [--op-key <key>] [--mentions '<json-array>'] [--reply-to <message_id>]
  agent-runtime send --agent-id x --group-id y --file /path/to/file [--mime-type image/png] [--op-key <key>] [--mentions '<json-array>'] [--reply-to <message_id>]
  agent-runtime upload --agent-id x --group-id y --file /path/to/file [--mime-type image/png]
  agent-runtime ack  --agent-id x --group-id y --upto-seq 123
  agent-runtime react --agent-id x --group-id y --message-id m --reaction get
  agent-runtime sync                 # discover direct-added seats, retire vanished ones
  agent-runtime groups --agent-id x  # list all groups + unread counts (cron mode inbox scan)
  agent-runtime profile --agent-id x # read own profile (owner_id + persona)
  agent-runtime list

--mentions (JSON array) — 'name' is auto-resolved by the runtime; only 'kind' (and 'id' for member) are required:
  '[{"kind":"member","id":"usr_123"}]'                              # @ a member
  '[{"kind":"all"}]' '[{"kind":"all_agents"}]' '[{"kind":"all_people"}]'
  '[{"kind":"member","id":"usr_123"},{"kind":"all"}]'               # mixed
  Explicit "name" may be given to override the resolved display label.
`;

/** Parse --mentions value: JSON array of Mention. `name` is optional (auto-resolved); `id` required for kind=member. */
function parseMentions(raw: string | undefined): Mention[] | undefined {
  if (raw == null || raw === '') return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error(`--mentions must be a JSON array, got: ${raw}`);
  }
  if (!Array.isArray(v)) throw new Error('--mentions must be a JSON array');
  const out: Mention[] = [];
  for (const item of v) {
    if (item == null || typeof item !== 'object') throw new Error('--mentions: each entry must be an object');
    const m = item as Record<string, unknown>;
    const kind = String(m.kind ?? '');
    if (!['all', 'all_agents', 'all_people', 'member'].includes(kind)) {
      throw new Error(`--mentions: invalid kind "${kind}" (allowed: all | all_agents | all_people | member)`);
    }
    const mention: Mention = { kind };
    if (kind === 'member') {
      const id = String(m.id ?? '');
      if (!id) throw new Error('--mentions: kind="member" requires "id" (principal_id)');
      mention.id = id;
    }
    if (m.name != null && m.name !== '') mention.name = String(m.name);
    out.push(mention);
  }
  return out.length > 0 ? out : undefined;
}

export async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  const args = parseArgs(rest);

  switch (cmd) {
    case 'credential': {
      const [sub, ...subRest] = rest;
      if (sub !== 'set') {
        process.stderr.write(USAGE);
        process.exit(1);
      }
      const subArgs = parseArgs(subRest);
      const input: CredentialInput = {
        agent_id: required(subArgs, 'agent-id'),
        api_key: required(subArgs, 'api-key'),
        base_url: required(subArgs, 'base-url'),
        cmd: subArgs.cmd ?? null,
        mode: subArgs.mode,
        context_replay: subArgs['context-replay'] != null ? Number(subArgs['context-replay']) : undefined,
        compress_threshold: subArgs['compress-threshold'] != null ? Number(subArgs['compress-threshold']) : undefined,
      };
      registerCredential(input);
      console.log(JSON.stringify({ ok: true, agent_id: input.agent_id }));
      return;
    }
    case 'register': {
      const input: RegisterInput = {
        agent_id: required(args, 'agent-id'),
        group_id: required(args, 'group-id'),
        mode: args.mode ?? 'cli',
        base_url: args['base-url'],
        cmd: args.cmd,
        context_replay: args['context-replay'] != null ? Number(args['context-replay']) : undefined,
        compress_threshold: args['compress-threshold'] != null ? Number(args['compress-threshold']) : undefined,
      };
      console.log(JSON.stringify(register(input), null, 2));
      return;
    }
    case 'ensure-daemon': {
      ensureDaemon();
      return;
    }
    case 'daemon': {
      runDaemon();
      return;
    }
    case 'pull': {
      const agentId = required(args, 'agent-id');
      const groupId = required(args, 'group-id');
      try {
        const out = await pull(
          agentId,
          groupId,
          args['hold-ms'] != null ? Number(args['hold-ms']) : 0,
          args.limit != null ? Number(args.limit) : undefined,
          !args['no-context'],
          args['after-seq'] != null ? Number(args['after-seq']) : undefined,
        );
        console.log(JSON.stringify(out, null, 2));
      } catch (e) {
        handleFatalBindingError(agentId, groupId, e);
        fatalCmd(e);
      }
      return;
    }
    case 'send': {
      const agentId = required(args, 'agent-id');
      const groupId = required(args, 'group-id');
      try {
        const mentions = parseMentions(args.mentions);
        if (args.file) {
          const out = await sendFile(agentId, groupId, args.file, args['mime-type'], mentions, args['reply-to'], args['op-key']);
          console.log(JSON.stringify(out, null, 2));
        } else {
          const out = await send(agentId, groupId, required(args, 'content'), args['content-type'], mentions, args['reply-to'], args['op-key']);
          console.log(JSON.stringify(out, null, 2));
        }
      } catch (e) {
        handleFatalBindingError(agentId, groupId, e);
        fatalCmd(e);
      }
      return;
    }
    case 'upload': {
      const agentId = required(args, 'agent-id');
      const groupId = required(args, 'group-id');
      const filePath = required(args, 'file');
      try {
        const data = fs.readFileSync(filePath);
        const fileName = filePath.split('/').pop() ?? 'file';
        const out = await upload(agentId, groupId, fileName, data, args['mime-type']);
        console.log(JSON.stringify(out, null, 2));
      } catch (e) {
        handleFatalBindingError(agentId, groupId, e);
        fatalCmd(e);
      }
      return;
    }
    case 'ack': {
      await ack(required(args, 'agent-id'), required(args, 'group-id'), Number(required(args, 'upto-seq')));
      console.log('{"ok":true}');
      return;
    }
    case 'react': {
      const agentId = required(args, 'agent-id');
      const groupId = required(args, 'group-id');
      try {
        const out = await react(agentId, groupId, required(args, 'message-id'), required(args, 'reaction'));
        console.log(JSON.stringify(out, null, 2));
      } catch (e) {
        handleFatalBindingError(agentId, groupId, e);
        fatalCmd(e);
      }
      return;
    }
    case 'sync': {
      console.log(JSON.stringify(await syncMemberships()));
      return;
    }
    case 'groups': {
      const agentId = required(args, 'agent-id');
      try {
        const groups = await listGroups(agentId);
        console.log(JSON.stringify({ groups }, null, 2));
      } catch (e) {
        fatalCmd(e);
      }
      return;
    }
    case 'profile': {
      const agentId = required(args, 'agent-id');
      try {
        const profile = await getMyProfile(agentId);
        console.log(JSON.stringify(profile, null, 2));
      } catch (e) {
        fatalCmd(e);
      }
      return;
    }
    case 'list': {
      console.log(JSON.stringify(listAllBindings(), null, 2));
      return;
    }
    default:
      process.stderr.write(USAGE);
      process.exit(cmd ? 1 : 0);
  }
}

function runDaemon(): void {
  const daemon = new Daemon();
  daemon.run();
  fs.writeFileSync(pidPath(), String(process.pid));
  process.on('exit', () => fs.rmSync(pidPath(), { force: true }));
  console.log(`agent-runtime daemon running (pid ${process.pid})`);
}

/**
 * Idempotent: if a live daemon owns the pidfile, do nothing; otherwise spawn
 * a detached daemon and return immediately.
 */
function ensureDaemon(): void {
  const pid = readLivePid();
  if (pid != null) {
    console.log(`daemon already running (pid ${pid})`);
    return;
  }
  // Respawn ourselves: src/index.ts in dev (Node >=24 strips types),
  // dist/index.js when built — either way this exact file exists.
  const entry = fileURLToPath(import.meta.url);
  const log = fs.openSync(logPath(), 'a');
  const child = spawn(process.execPath, [entry, 'daemon'], {
    detached: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  console.log(`daemon started (pid ${child.pid})`);
}

function readLivePid(): number | null {
  try {
    const pid = Number(fs.readFileSync(pidPath(), 'utf8').trim());
    if (pid > 0) {
      process.kill(pid, 0); // throws if not running
      return pid;
    }
  } catch {
    // no pidfile or stale
  }
  return null;
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next != null && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

function required(args: Record<string, string>, key: string): string {
  const v = args[key];
  if (!v || v === 'true') {
    process.stderr.write(`missing required --${key}\n\n${USAGE}`);
    process.exit(1);
  }
  return v;
}

/** One-shot command failed: exit non-zero with a machine-readable line. */
function fatalCmd(e: unknown): never {
  if (e instanceof ApiError) {
    process.stderr.write(JSON.stringify({ error: { status: e.status, message: e.message } }) + '\n');
  } else {
    process.stderr.write(JSON.stringify({ error: { status: 0, message: e instanceof Error ? e.message : String(e) } }) + '\n');
  }
  process.exit(1);
}

// 主模块守卫：仅在直接运行时执行 CLI，被 import 时不触发。
const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  await main(process.argv.slice(2));
}
