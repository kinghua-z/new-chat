import type { Binding } from './db.ts';
import { countMessagesAfter, getSummary, messagesAfter, setSummary } from './db.ts';
import { invokeAgentOneshot } from './session.ts';
import type { AgentSession } from './session.ts';

/**
 * Rolling context compression. When the number of uncompressed messages
 * (seq > summary.upto_seq) exceeds the binding's threshold, ask the agent
 * itself to fold the oldest chunk into the existing summary.
 *
 * Compression runs against the LOCAL message store and never advances any
 * cursor — it only replaces old raw messages with a digest inside the
 * assembled context.
 *
 * When `session` is provided (the daemon's existing per-group session),
 * the task is dispatched to it directly instead of spawning a new process.
 */
export async function maybeCompress(binding: Binding, session?: AgentSession): Promise<boolean> {
  if (!binding.cmd) return false; // cron bindings compress on their own side
  const { upto_seq, summary } = getSummary(binding.group_id);
  const pending = countMessagesAfter(binding.group_id, upto_seq);
  if (pending <= binding.compress_threshold) return false;

  const chunk = messagesAfter(binding.group_id, upto_seq, binding.compress_threshold)
    .map((m) => JSON.parse(m.payload));
  if (chunk.length === 0) return false;

  const task = {
    kind: 'summarize' as const,
    context: {
      instruction:
        'Compress the conversation history below into a concise digest. ' +
        'Keep decisions, conclusions, action items, and anything a participant ' +
        'would need to understand future messages. Reply with the digest only.',
      previous_summary: summary || null,
    },
    messages: chunk,
  };

  let digest: string;
  try {
    if (session?.isAlive()) {
      // Reuse the daemon's existing session — no extra process.
      const replies = await session.runTask(task, 5 * 60_000);
      digest = replies.map((r) => r.content).join('\n').trim();
    } else {
      // Fallback: spawn a one-shot process (used outside the daemon, e.g. CLI ack).
      const replies = await invokeAgentOneshot(binding.cmd, task);
      digest = replies.map((r) => r.content).join('\n').trim();
    }
  } catch {
    return false; // compression failed — retry next round
  }

  if (!digest) return false;
  setSummary(binding.group_id, chunk[chunk.length - 1].seq, digest);
  return true;
}