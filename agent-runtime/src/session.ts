import { spawn, type ChildProcess } from 'node:child_process';
import type { Mention } from './backend.ts';

export interface AgentReply {
  content: string;
  content_type: string;
  mentions?: Mention[];
  /** If the agent wants to reply to a specific message. */
  reply_to?: string;
}

export interface TaskPayload {
  task_id: string;
  kind: 'chat' | 'summarize';
  context: unknown;
  messages: unknown[];
  /** Runtime-side task timeout in milliseconds. Agent may inspect this to pace its work. */
  timeout_ms?: number;
}

/**
 * Line-delimited JSON protocol between the runtime and an agent session:
 *   runtime -> agent stdin:  {"task_id":"...","kind":"chat","context":{...},"messages":[...],"timeout_ms":1800000}
 *   agent -> runtime stdout: {"type":"reply","task_id":"...","content":"...","content_type":"markdown","mentions":[...],"reply_to":"msg_x"}  (0..n)
 *                            `mentions[].name` is optional; the runtime resolves it (member → group directory, all* → canonical label) before posting.
 *                            {"type":"done","task_id":"..."}  (exactly one, ends the task)
 */
export class AgentSession {
  private proc: ChildProcess;
  private buf = '';
  private waiters = new Map<string, { replies: AgentReply[]; resolve: (r: AgentReply[]) => void; reject: (e: Error) => void }>();
  private seq = 0;
  private cmd: string;
  private tainted = false;
  lastUsedAt = Date.now();

  constructor(cmd: string) {
    this.cmd = cmd;
    this.proc = spawn(cmd, { shell: true, stdio: ['pipe', 'pipe', 'inherit'] });
    this.proc.stdout!.setEncoding('utf8');
    this.proc.stdout!.on('data', (chunk: string) => this.onData(chunk));
    this.proc.on('exit', (code) => {
      console.warn(`[agent-runtime] session exited (code=${code}), cmd: ${cmd}`);
      this.failAll(new Error(`agent session exited (${code})`));
    });
    this.proc.on('error', (err) => {
      console.error(`[agent-runtime] session error: ${err.message}, cmd: ${cmd}`);
      this.failAll(err);
    });
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      const nl = this.buf.indexOf('\n');
      if (nl < 0) break;
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg: { type?: string; task_id?: string; content?: string; content_type?: string; mentions?: Mention[]; reply_to?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // agent's own log output on stdout is ignored
      }
      const taskId = msg.task_id ?? '';
      const w = this.waiters.get(taskId);
      if (!w) continue;
      if (msg.type === 'reply') {
        w.replies.push({
          content: String(msg.content ?? ''),
          content_type: msg.content_type ?? 'text',
          ...(Array.isArray(msg.mentions) && msg.mentions.length > 0 ? { mentions: msg.mentions } : {}),
          ...(msg.reply_to ? { reply_to: msg.reply_to } : {}),
        });
      } else if (msg.type === 'done') {
        this.waiters.delete(taskId);
        w.resolve(w.replies);
      }
    }
  }

  private failAll(err: Error): void {
    for (const w of this.waiters.values()) w.reject(err);
    this.waiters.clear();
  }

  async runTask(task: Omit<TaskPayload, 'task_id'>, timeoutMs = 60 * 60_000): Promise<AgentReply[]> {
    if (this.tainted) throw new Error('session tainted — previous task timed out');
    const taskId = `t${Date.now()}-${++this.seq}`;
    const payload: TaskPayload = { task_id: taskId, timeout_ms: timeoutMs, ...task };
    this.lastUsedAt = Date.now();
    return new Promise<AgentReply[]>((resolve, reject) => {
      this.waiters.set(taskId, { replies: [], resolve, reject });
      const timer = setTimeout(() => {
        this.waiters.delete(taskId);
        this.tainted = true;
        console.warn(`[agent-runtime] session task ${taskId} timed out after ${timeoutMs}ms, killing process`);
        // Kill the process so it doesn't stream into the next task.
        try { this.proc.kill('SIGTERM'); } catch { /* already gone */ }
        // SIGKILL fallback after 2s.
        setTimeout(() => {
          try { this.proc.kill('SIGKILL'); } catch { /* already gone */ }
        }, 2_000);
        reject(new Error(`task ${taskId} timed out`));
      }, timeoutMs);
      const origResolve = this.waiters.get(taskId)!.resolve;
      this.waiters.get(taskId)!.resolve = (r) => { clearTimeout(timer); origResolve(r); };
      this.proc.stdin!.write(JSON.stringify(payload) + '\n');
    });
  }

  isAlive(): boolean {
    return this.proc.exitCode == null && !this.proc.killed && !this.tainted;
  }

  close(): void {
    console.log(`[agent-runtime] session closing, cmd: ${this.cmd}`);
    try { this.proc.kill('SIGTERM'); } catch { /* already gone */ }
    // SIGKILL fallback after 2s.
    setTimeout(() => {
      try { this.proc.kill('SIGKILL'); } catch { /* already gone */ }
    }, 2_000);
  }
}

/** One-shot invocation: spawn, run a single task, collect replies, exit. */
export async function invokeAgentOneshot(cmd: string, task: Omit<TaskPayload, 'task_id'>): Promise<AgentReply[]> {
  const session = new AgentSession(cmd);
  try {
    return await session.runTask(task);
  } finally {
    session.close();
  }
}