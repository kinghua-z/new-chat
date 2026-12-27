import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useCallback, useMemo } from "react";
import type { ReactNode } from "react";
import type { Mention, Principal } from "../lib/types";
import { buildMentionEntries, highlightMentionsInChildren, type MentionHint } from "../lib/mention";

/** remark 插件放到模块级，保持引用稳定，避免每次渲染新建数组 */
const REMARK_PLUGINS = [remarkGfm];

/** 去掉代码块内容尾部的换行符（markdown 围栏代码自带 \n，pre 里会多一行空白） */
function chompTrailingNewline(children: ReactNode): ReactNode {
  if (typeof children === "string") return children.replace(/\n+$/, "");
  if (Array.isArray(children)) {
    const next = [...children];
    const last = next[next.length - 1];
    if (typeof last === "string") next[next.length - 1] = last.replace(/\n+$/, "");
    return next;
  }
  return children;
}

interface MarkdownViewProps {
  source: string;
  /** 可选：消息自带的 @ 提及元数据 + 群成员兜底名单 + 当前用户，用于把 @<name> 渲染成高亮 */
  mentions?: Mention[] | null;
  mentionHints?: MentionHint[];
  user?: Principal | null;
}

/**
 * 消息气泡里的 Markdown 渲染。用 components 映射到现有设计令牌，
 * 不引入 typography 插件；react-markdown 默认不渲染原始 HTML，安全。
 *
 * 传入 mentions / mentionHints / user 时，所有叶子文本节点会经过
 * highlightMentionsInChildren 处理，把 `@<name>` 渲染成 @ 高亮。
 * 代码块（pre / inline code）跳过，避免误伤代码内容。
 */
export function MarkdownView({ source, mentions, mentionHints, user }: MarkdownViewProps) {
  const entries = useMemo(
    () => buildMentionEntries(mentions, mentionHints ?? [], user ?? null),
    [mentions, mentionHints, user],
  );
  const hl = useCallback(
    (children: ReactNode) => highlightMentionsInChildren(children, entries),
    [entries],
  );

  // components 必须保持引用稳定：每次渲染新建匿名组件会让 React 视为类型变化，
  // 卸载并重建整棵 markdown 子树（DOM 节点被替换，外部注入的锚点 id 会丢失）
  const components = useMemo<Components>(
    () => ({
      h1: ({ children }) => <h1 className="mb-2 mt-3 text-lg font-bold first:mt-0">{hl(children)}</h1>,
      h2: ({ children }) => <h2 className="mb-2 mt-3 text-base font-bold first:mt-0">{hl(children)}</h2>,
      h3: ({ children }) => <h3 className="mb-1.5 mt-2.5 text-sm font-bold first:mt-0">{hl(children)}</h3>,
      h4: ({ children }) => <h4 className="mb-1 mt-2 text-sm font-semibold text-ink-700 first:mt-0">{hl(children)}</h4>,
      p: ({ children }) => <p className="mb-2 last:mb-0">{hl(children)}</p>,
      a: ({ href, children }) => (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="font-bold text-pop-pink underline decoration-pop-pink/40 underline-offset-2 hover:decoration-pop-pink"
        >
          {children}
        </a>
      ),
      ul: ({ children }) => <ul className="mb-2 list-disc pl-5 last:mb-0">{children}</ul>,
      ol: ({ children }) => <ol className="mb-2 list-decimal pl-5 last:mb-0">{children}</ol>,
      li: ({ children }) => <li className="mb-0.5">{hl(children)}</li>,
      blockquote: ({ children }) => (
        <blockquote className="mb-2 border-l-2 border-ink-200 pl-3 text-ink-500 last:mb-0">
          {hl(children)}
        </blockquote>
      ),
      code: ({ className, children }) => {
        const isBlock = /language-/.test(className ?? "");
        if (isBlock) {
          return <code className="font-mono text-[13px]">{chompTrailingNewline(children)}</code>;
        }
        // inline code 不做 mention 高亮（代码内容应当原样显示）
        return (
          <code className="rounded bg-ink-100 px-1 py-0.5 font-mono text-[13px] text-pop-pink">
            {children}
          </code>
        );
      },
      pre: ({ children }) => (
        <pre className="mb-2 overflow-x-auto rounded-lg bg-ink-900 p-3 text-ink-50 last:mb-0">
          {children}
        </pre>
      ),
      table: ({ children }) => (
        <div className="mb-2 overflow-x-auto last:mb-0">
          <table className="border-collapse text-[13px]">{children}</table>
        </div>
      ),
      th: ({ children }) => (
        <th className="border border-ink-200 bg-ink-50 px-2 py-1 text-left font-bold">{hl(children)}</th>
      ),
      td: ({ children }) => <td className="border border-ink-200 px-2 py-1">{hl(children)}</td>,
      hr: () => <hr className="my-3 border-ink-100" />,
      strong: ({ children }) => <strong className="font-bold">{hl(children)}</strong>,
      del: ({ children }) => <del className="text-ink-400">{hl(children)}</del>,
      input: ({ checked, ...props }) => (
        <input {...props} checked={checked} readOnly disabled className="mr-1 align-middle" />
      ),
    }),
    [hl],
  );

  return (
    // whitespace-normal：覆盖气泡的 whitespace-pre-wrap，让 markdown 软换行按标准折叠为空格
    <div className="md-body whitespace-normal text-sm leading-relaxed text-ink-900">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {source}
      </ReactMarkdown>
    </div>
  );
}
