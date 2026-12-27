import readline from 'node:readline';

// 模拟 agent session：从 stdin 逐行读 JSON 任务，按 AGENT_BEHAVIOR 控制行为，
// 默认回一条 reply + done。
//   echo     -> 正常回复（summarize 任务回「摘要」，chat 任务回「回复：N 条」）
//   garbage  -> 先输出一行非法 JSON 再正常回复（测试非法行被忽略）
//   silent   -> 不回复（测试任务超时）
//   exit     -> 立即退出（测试进程退出导致任务失败）

const behavior = process.env.AGENT_BEHAVIOR ?? 'echo';

if (behavior === 'exit') process.exit(0);

const rl = readline.createInterface({ input: process.stdin });

rl.on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (!m || !m.task_id) return;
  if (behavior === 'silent') return;
  if (behavior === 'garbage') process.stdout.write('this is not json\n');
  const content = m.kind === 'summarize' ? '摘要' : `回复：${m.messages?.length ?? 0} 条`;
  process.stdout.write(JSON.stringify({ type: 'reply', task_id: m.task_id, content, content_type: 'text' }) + '\n');
  process.stdout.write(JSON.stringify({ type: 'done', task_id: m.task_id }) + '\n');
});
