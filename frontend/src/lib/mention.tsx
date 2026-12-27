import type { ReactNode } from "react";
import type { Mention, Principal } from "./types";

/** mention 高亮用的候选条目（name + 是否 @ 我） */
export interface MentionHint {
  name: string;
  isMe: boolean;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 合并 mentions 元数据 + 兜底 hints，去重、按 name 长度降序（避免短名抢占长名匹配） */
export function buildMentionEntries(
  mentions: Mention[] | null | undefined,
  hints: MentionHint[],
  user: Principal | null
): MentionHint[] {
  const entries: MentionHint[] = [];
  const seen = new Set<string>();
  for (const m of mentions ?? []) {
    if (!m.name || seen.has(m.name)) continue;
    seen.add(m.name);
    entries.push({ name: m.name, isMe: m.kind === "member" && !!user && m.id === user.id });
  }
  for (const h of hints) {
    if (!h.name || seen.has(h.name)) continue;
    seen.add(h.name);
    entries.push(h);
  }
  return entries.sort((a, b) => b.name.length - a.name.length);
}

/**
 * 把纯文本里的 `@<name>` 片段渲染成高亮 <span>。
 * entries 必须已经按 name 长度降序（用 buildMentionEntries 构造）。
 * 不匹配任何 entry 的 @ 文本原样输出。
 */
export function renderMentionText(text: string, entries: MentionHint[]): ReactNode {
  if (entries.length === 0 || !text) return text;
  const pattern = entries.map((e) => escapeRegex(e.name)).join("|");
  if (!pattern) return text;
  const re = new RegExp(`@(${pattern})(?![A-Za-z0-9_])`, "g");
  const parts: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  let matched = false;
  while ((m = re.exec(text)) !== null) {
    matched = true;
    if (m.index > last) parts.push(<span key={i++}>{text.slice(last, m.index)}</span>);
    const entry = entries.find((e) => e.name === m![1]);
    parts.push(
      <span
        key={i++}
        className={`font-bold ${entry?.isMe ? "text-pop-orange" : "text-pop-pink"}`}
      >
        {m[0]}
      </span>
    );
    last = m.index + m[0].length;
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  if (!matched) return text;
  if (last < text.length) parts.push(<span key={i++}>{text.slice(last)}</span>);
  return parts;
}

/**
 * 处理 React children：每个 string 节点做 mention 高亮，其余类型原样返回。
 * 供 MarkdownView 在叶子文本上套用。
 */
export function highlightMentionsInChildren(children: ReactNode, entries: MentionHint[]): ReactNode {
  if (entries.length === 0) return children;
  if (typeof children === "string") return renderMentionText(children, entries);
  if (Array.isArray(children)) {
    return children.map((c, i) =>
      typeof c === "string" ? <span key={i}>{renderMentionText(c, entries)}</span> : c
    );
  }
  return children;
}
