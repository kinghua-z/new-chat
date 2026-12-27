import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { http, uploadFile, ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { readRecent, upsertMessages } from "../store/messageCache";
import { useI18n } from "../i18n";
import type { TranslationKey } from "../i18n/zh";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { MarkdownView } from "./MarkdownView";
import { ImageLightbox } from "./ImageLightbox";
import { Spinner } from "./Spinner";
import { isSystem } from "../lib/avatar";
import type { FilePayload, Group, Message, Member, Mention, Principal, ReactionSummary, ReplySnippet } from "../lib/types";
import { buildMentionEntries, renderMentionText, type MentionHint } from "../lib/mention";
import { compressImage, blobToFile } from "../lib/image";

interface ChatViewProps {
  group: Group;
  onOpenSettings: () => void;
  /** 空群时头部「添加群成员」按钮：直接弹出邀请弹窗 */
  onAddMember: () => void;
  /** 移动端返回会话列表 */
  onBack?: () => void;
}

const PAGE = 50;
/** 消息增量拉取长轮询持有时长（毫秒），0 表示立即返回 */
const HOLD_MS = 30_000;

/** 客户端文件格式白名单（与后端保持一致） */
const ALLOWED_FILE_EXTENSIONS = [
  "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp",
  "pdf", "txt", "md", "csv",
  "html", "htm", "js", "css", "svg", "xml", "json",
  "mp3", "mp4", "m4a", "wav", "ogg", "mov",
  "zip", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
];

/** 支持的表情（顺序即选择器展示顺序），与后端白名单一致 */
const REACTION_CODES = ["ok", "get", "yes", "no", "+1", "like"] as const;
type ReactionCode = (typeof REACTION_CODES)[number];
/** 通用 emoji 展示（OK👌 YES✅ NO❌ +1👍 点赞👏） */
const REACTION_EMOJI: Record<Exclude<ReactionCode, "get">, string> = {
  ok: "👌",
  yes: "✅",
  no: "❌",
  "+1": "👍",
  like: "👏",
};

/** 渲染表情：GET 用自绘字母（大小、黄色参考 👌 的手掌色），其余用通用 emoji */
function ReactionGlyph({ code, size }: { code: string; size: number }) {
  if (code === "get") {
    return (
      <span
        className="font-extrabold leading-none"
        style={{ color: "#FFD666", fontSize: size * 0.66, letterSpacing: 0.5 }}
      >
        GET
      </span>
    );
  }
  const emoji = REACTION_EMOJI[code as keyof typeof REACTION_EMOJI] ?? code;
  return (
    <span className="leading-none" style={{ fontSize: size }}>
      {emoji}
    </span>
  );
}

type Candidate = { kind: Mention["kind"]; id?: string; name: string; typ?: string; platform?: string | null };
type SendState = "sending" | "failed" | undefined;

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function ChatView({ group, onOpenSettings, onAddMember, onBack }: ChatViewProps) {
  const user = useAuth((s) => s.user);
  const t = useI18n((s) => s.t);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [groupMembers, setGroupMembers] = useState<Member[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [mentionIndex, setMentionIndex] = useState(0);
  const [animIds, setAnimIds] = useState<Set<string>>(new Set());
  const [sendStates, setSendStates] = useState<Record<string, SendState>>({});
  // 发送失败时的具体错误信息（按消息 ID 存储）
  const [sendErrors, setSendErrors] = useState<Record<string, string>>({});
  // @快速删除：记录「待删除」状态的提及区间（第一次 Backspace 置灰，第二次整体删除）
  const [armedMention, setArmedMention] = useState<{ start: number; end: number } | null>(null);
  const [mdMode, setMdMode] = useState(false);
  const [mdPreview, setMdPreview] = useState(false);
  const [replyTarget, setReplyTarget] = useState<Message | null>(null);
  // 图片大图预览
  const [lightbox, setLightbox] = useState<{ url: string; name?: string } | null>(null);
  // 用户上滑浏览历史时，新消息不自动滚动，改为计数提示
  const [newMsgCount, setNewMsgCount] = useState(0);
  const userScrolledUpRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const mentionListRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const cursorRef = useRef<number>(0);
  const firstSeqRef = useRef<number>(0);
  const groupIdRef = useRef<string>(group.id);
  const firstLoadDoneRef = useRef(false);
  // 镜像 messages 状态，供轮询回调读取（避免重建 callback/interval）
  const messagesRef = useRef<Message[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const scrollToBottom = useCallback(() => {
    userScrolledUpRef.current = false;
    setNewMsgCount(0);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const markAnimated = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setAnimIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.add(id));
      return next;
    });
  }, []);

  // 拉取当前活跃成员（@候选）；新成员入群会产生系统消息，因此在新消息到达时刷新即可拿到新成员
  const loadMembers = useCallback(
    async (gid: string) => {
      try {
        const res = await http.get<{ members: Member[] }>(`/groups/${gid}/members`);
        setGroupMembers(
          res.members.filter((m) => m.state === "active" && m.principal_id !== user?.id)
        );
      } catch {
        /* 保留旧列表 */
      }
    },
    [user?.id]
  );

  // 轮询增量拉取消息表情：覆盖当前已加载窗口（最旧一条已加载消息之后）的所有消息
  const loadReactions = useCallback(async (gid: string) => {
    try {
      // 窗口起点 = 最旧一条已加载消息的 seq - 1（窗口内不含表情的消息会被正确置空；
      // 不能用最新 seq，否则窗口外的消息会被误判为"无表情"而被清空）
      const oldest = messagesRef.current[0]?.seq;
      const after = oldest && oldest > 0 ? oldest - 1 : 0;
      const res = await http.get<{ reactions: Record<string, ReactionSummary[]> }>(
        `/groups/${gid}/reactions?after_seq=${after}`
      );
      const map = res.reactions;
      setMessages((prev) => {
        let changed = false;
        const next = prev.map((m) => {
          if (m.seq <= after) return m; // 窗口外的消息保持原样
          const r = map[m.id] ?? [];
          if (JSON.stringify(r) === JSON.stringify(m.reactions ?? [])) return m;
          changed = true;
          return { ...m, reactions: r };
        });
        return changed ? next : prev;
      });
    } catch {
      /* 表情刷新失败不影响主流程 */
    }
  }, []);

  /** 添加/移除表情（乐观更新，失败回滚） */
  const toggleReaction = useCallback(
    async (msg: Message, code: ReactionCode) => {
      const mine = msg.reactions?.find((r) => r.reaction === code)?.mine ?? false;
      const gid = groupIdRef.current;
      // 乐观更新
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== msg.id) return m;
          const list = [...(m.reactions ?? [])];
          const idx = list.findIndex((r) => r.reaction === code);
          if (mine) {
            if (idx >= 0) {
              const e = list[idx];
              const names = e.names.filter((n) => n !== user?.name);
              const users = e.users.filter((u) => u.id !== user?.id);
              if (e.count <= 1) list.splice(idx, 1);
              else list[idx] = { ...e, count: e.count - 1, mine: false, names, users };
            }
          } else if (idx >= 0) {
            const e = list[idx];
            list[idx] = {
              ...e,
              count: e.count + 1,
              mine: true,
              names: [...e.names, user?.name ?? ""],
              users: [...e.users, { id: user?.id ?? "", name: user?.name ?? "", typ: user?.typ ?? "human", platform: null }],
            };
          } else {
            list.push({
              reaction: code,
              count: 1,
              mine: true,
              names: [user?.name ?? ""],
              users: [{ id: user?.id ?? "", name: user?.name ?? "", typ: user?.typ ?? "human", platform: null }],
            });
          }
          return { ...m, reactions: list };
        })
      );
      try {
        const res = mine
          ? await http.delete<{ reactions: ReactionSummary[] }>(
              `/groups/${gid}/messages/${msg.id}/reactions/${encodeURIComponent(code)}`
            )
          : await http.put<{ reactions: ReactionSummary[] }>(
              `/groups/${gid}/messages/${msg.id}/reactions`,
              { reaction: code }
            );
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, reactions: res.reactions } : m))
        );
      } catch {
        // 失败回滚：以服务端为准重新拉一次
        loadReactions(gid);
      }
    },
    [user?.id, user?.name, user?.typ, loadReactions]
  );

  const loadNewer = useCallback(
    async (gid: string, holdMs?: number) => {
      const hold = holdMs ? `&hold_ms=${holdMs}` : '';
      const res = await http.get<{ messages: Message[]; next_after_seq: number; has_more: boolean }>(
        `/groups/${gid}/messages?after_seq=${cursorRef.current}&limit=${PAGE}${hold}`
      );
      const msgs = res.messages;
      if (msgs.length > 0) {
        setMessages((prev) => {
          const byId = new Map(prev.map((m) => [m.id, m]));
          for (const m of msgs) byId.set(m.id, m);
          return Array.from(byId.values()).sort((a, b) => a.seq - b.seq);
        });
        // Only animate messages that arrive after the initial load.
        if (firstLoadDoneRef.current) markAnimated(msgs.map((m) => m.id));
        cursorRef.current = res.next_after_seq;
        const latestSeq = msgs[msgs.length - 1].seq;
        if (latestSeq > firstSeqRef.current) {
          firstSeqRef.current = latestSeq;
        }
        http.post(`/groups/${gid}/read`, { seq: latestSeq }).catch(() => {});
        // 新消息（如入群系统消息）到达时刷新成员列表，保证 @ 候选包含新成员
        loadMembers(gid);
        // 增量消息写入本地缓存（幂等 upsert，多 Tab 安全）
        void upsertMessages(gid, msgs);
      }
    },
    [markAnimated, loadMembers]
  );

  const loadOlder = useCallback(
    async (gid: string) => {
      const oldest = messages[0];
      if (!oldest) return;
      setLoadingHistory(true);
      try {
        const res = await http.get<{ messages: Message[] }>(
          `/groups/${gid}/messages?before_seq=${oldest.seq}&limit=${PAGE}`
        );
        if (res.messages.length > 0) {
          setMessages((prev) => {
            const byId = new Map(prev.map((m) => [m.id, m]));
            for (const m of res.messages) byId.set(m.id, m);
            return Array.from(byId.values()).sort((a, b) => a.seq - b.seq);
          });
          // 历史消息同样写缓存（超出上限会被 LRU 裁剪）
          void upsertMessages(gid, res.messages);
        }
      } finally {
        setLoadingHistory(false);
      }
    },
    [messages]
  );

  // Reset + initial load when switching groups.
  useEffect(() => {
    let alive = true;
    groupIdRef.current = group.id;
    cursorRef.current = 0;
    firstSeqRef.current = 0;
    firstLoadDoneRef.current = false;
    setMessages([]);
    setInput("");
    setMentionOpen(false);
    setAnimIds(new Set());
    setSendStates({});
    setReplyTarget(null);
    setMdPreview(false);
    setNewMsgCount(0);
    userScrolledUpRef.current = false;
    // 首屏直渲：先读本地缓存立即展示历史，再以缓存最大 seq 为游标后台增量补齐；
    // 无缓存时退化为现状的全量拉取。
    (async () => {
      const cached = await readRecent(group.id, PAGE);
      if (!alive) return;
      if (cached.hasCache) {
        cursorRef.current = cached.latestSeq;
        setMessages(cached.messages);
      }
      loadNewer(group.id).finally(() => {
        // alive 检查：避免 StrictMode 双调用或快速切换时首次加载被误标记为"新消息"而播放进场动画
        if (alive) firstLoadDoneRef.current = true;
      });
    })();
    return () => {
      alive = false;
    };
  }, [group.id, loadNewer]);

  // Load active members for @ mention completion.
  useEffect(() => {
    loadMembers(group.id);
  }, [group.id, loadMembers]);

  // 长轮询增量拉取新消息（替代原来的 setInterval 定时轮询）。
  // 后端已支持 hold_ms 参数，keep-alive 等待至多 HOLD_MS 毫秒，
  // 有新消息时服务端立即返回，超时则返回空，前端继续下一次长轮询。
  useEffect(() => {
    let stopped = false;
    const gid = groupIdRef.current;
    // 等待初始加载完成（初始加载在另一个 effect 中异步进行）再开始长轮询，
    // 避免与首屏全量拉取并发
    let initialDelay: ReturnType<typeof setTimeout>;

    const poll = async () => {
      initialDelay = setTimeout(async () => {
        while (!stopped && groupIdRef.current === gid) {
          try {
            await loadNewer(gid, HOLD_MS);
          } catch {
            // 网络错误等，稍后重试
            if (!stopped && groupIdRef.current === gid) {
              await new Promise((r) => setTimeout(r, 3000));
            }
            continue;
          }
          if (!stopped && groupIdRef.current === gid) {
            try {
              await loadReactions(gid);
            } catch {
              /* 表情刷新失败不影响主流程 */
            }
          }
        }
      }, 800);
    };

    poll();

    return () => {
      stopped = true;
      clearTimeout(initialDelay);
    };
  }, [loadNewer, loadReactions]);

  useEffect(() => {
    if (userScrolledUpRef.current) {
      // 用户正在浏览历史，不自动滚动，改为计数提示
      setNewMsgCount((c) => c + 1);
    } else {
      scrollToBottom();
    }
  }, [messages.length, scrollToBottom]);

  // 输入框高度：普通模式随内容自适应（默认两行、最高 8 行）；
  // Markdown 模式固定为默认高度的 4 倍
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const LINE = 20; // 行高（text-sm leading）
    const DEFAULT_H = 2 * LINE + 20; // 默认两行（含 py-2.5 内边距）
    if (mdMode) {
      el.style.height = `${4 * DEFAULT_H}px`;
      return;
    }
    el.style.height = "auto";
    const h = Math.max(el.scrollHeight + LINE, DEFAULT_H); // 内容高度+一行
    el.style.height = `${Math.min(h, 160)}px`;
  }, [input, mdMode, mdPreview]);

  // @弹层键盘导航：选中项变化时自动滚动。
  // 向下选择时让选中项保持在可视区倒数第三个；向上选择时滚到顶部对齐。
  useEffect(() => {
    if (!mentionOpen) return;
    const container = mentionListRef.current;
    const item = container?.querySelector<HTMLElement>(`[data-mention-idx="${mentionIndex}"]`);
    if (!container || !item) return;
    const ITEM_H = 32; // 单行大致高度（py-1.5 + text-sm）
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < container.scrollTop) {
      container.scrollTop = top;
    } else if (bottom > container.scrollTop + container.clientHeight - 2 * ITEM_H) {
      container.scrollTop = bottom - container.clientHeight + 2 * ITEM_H;
    }
  }, [mentionIndex, mentionOpen]);

  const candidates: Candidate[] = [
    { kind: "all", name: t("mention.all") },
    { kind: "all_agents", name: t("mention.allAgents") },
    { kind: "all_people", name: t("mention.allPeople") },
    ...groupMembers.map((m) => ({
      kind: "member" as const,
      id: m.principal_id,
      name: m.name,
      typ: m.typ,
      platform: m.platform,
    })),
  ];

  const matches = (c: Candidate) =>
    !mentionQuery || c.name.toLowerCase().includes(mentionQuery.toLowerCase());

  // @弹层分组：@all 系列 → 智能体 → 人类
  const mentionGroups: { label: string; items: Candidate[] }[] = [
    { label: t("mention.group.quick"), items: candidates.filter((c) => c.kind !== "member" && matches(c)) },
    { label: t("group.agents"), items: candidates.filter((c) => c.kind === "member" && c.typ === "agent" && matches(c)) },
    { label: t("group.people"), items: candidates.filter((c) => c.kind === "member" && c.typ !== "agent" && matches(c)) },
  ].filter((g) => g.items.length > 0);

  // 键盘导航用的扁平列表（顺序与分组渲染一致）
  const filtered = mentionGroups.flatMap((g) => g.items);

  // 消息高亮用的兜底名单：@快捷项 + 我 + 群内成员（用于对方消息缺少 mentions 元数据时的匹配）
  const mentionHints = useMemo<MentionHint[]>(() => {
    const hints: MentionHint[] = [
      { name: t("mention.all"), isMe: false },
      { name: t("mention.allAgents"), isMe: false },
      { name: t("mention.allPeople"), isMe: false },
    ];
    if (user?.name) hints.push({ name: user.name, isMe: true });
    for (const m of groupMembers) hints.push({ name: m.name, isMe: false });
    return hints;
  }, [t, user?.name, groupMembers]);

  // principal_id → 实时名字（来自群成员列表）。作者改名后历史消息仍展示新名，
  // 不再依赖消息里的 author_name 快照；查不到时回退到消息快照名。
  const memberNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of groupMembers) map.set(m.principal_id, m.name);
    return map;
  }, [groupMembers]);

  function findMentionRanges(text: string): { start: number; end: number; name: string }[] {
    // 最长名字优先匹配；名字后紧跟字母/数字/下划线时视为没输完，不识别（@小助手abc ✗；请@小助手看一下 ✓）
    const sorted = [...candidates].sort((a, b) => b.name.length - a.name.length);
    const pattern = sorted.map((c) => escapeRegex(c.name)).join("|");
    if (!pattern) return [];
    const re = new RegExp(`@(${pattern})(?![A-Za-z0-9_])`, "g");
    const ranges: { start: number; end: number; name: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      ranges.push({ start: m.index, end: m.index + m[0].length, name: m[1] });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return ranges;
  }

  function parseMentions(text: string): Mention[] {
    const sorted = [...candidates].sort((a, b) => b.name.length - a.name.length);
    const pattern = sorted.map((c) => escapeRegex(c.name)).join("|");
    if (!pattern) return [];
    const re = new RegExp(`@(${pattern})(?![A-Za-z0-9_])`, "g");
    const found = new Map<string, Mention>();
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const name = m[1];
      const c = candidates.find((x) => x.name === name);
      if (c) found.set(`${c.kind}:${c.id ?? c.name}`, { kind: c.kind, id: c.id, name: c.name });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return Array.from(found.values());
  }

  function toSnippet(m: Message): ReplySnippet {
    return {
      id: m.id,
      author_id: m.author.id,
      author_name: m.author.name,
      author_typ: m.author.typ,
      content: m.content.slice(0, 200),
      content_type: m.content_type,
    };
  }

  async function sendPayload(
    content: string,
    contentType: string,
    localId: string,
    replyTo?: string | null
  ) {
    setSendStates((p) => ({ ...p, [localId]: "sending" }));
    try {
      const mentions = contentType === "text" ? parseMentions(content) : [];
      await http.post(`/groups/${groupIdRef.current}/messages`, {
        content,
        content_type: contentType,
        ...(mentions.length > 0 ? { mentions } : {}),
        ...(replyTo ? { reply_to: replyTo } : {}),
      });
      // Success: drop the optimistic bubble, then pull the real one in.
      setMessages((prev) => prev.filter((m) => m.id !== localId));
      setSendStates((p) => {
        const { [localId]: _drop, ...rest } = p;
        return rest;
      });
      await loadNewer(groupIdRef.current);
      scrollToBottom();
    } catch {
      setSendStates((p) => ({ ...p, [localId]: "failed" }));
    }
  }

  function pushOptimistic(localId: string, content: string, contentType: string, reply?: Message | null) {
    const optimistic: Message = {
      id: localId,
      group_id: group.id,
      seq: cursorRef.current + 0.5,
      author: { id: user!.id, name: user!.name, typ: user!.typ },
      kind: "message",
      content,
      content_type: contentType,
      mentions: contentType === "text" ? parseMentions(content) : [],
      reply_to: reply?.id ?? null,
      reply_to_message: reply ? toSnippet(reply) : null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimistic]);
    markAnimated([localId]);
    scrollToBottom();
  }

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    setSending(true);
    // Optimistic UI: show the bubble immediately.
    const localId = `local-${Date.now()}`;
    const contentType = mdMode ? "markdown" : "text";
    const reply = replyTarget;
    pushOptimistic(localId, text, contentType, reply);
    setInput("");
    setMentionOpen(false);
    setReplyTarget(null);
    scrollToBottom();
    try {
      await sendPayload(text, contentType, localId, reply?.id);
    } finally {
      setSending(false);
    }
  }

  /** 上传文件/图片并作为消息发送（带乐观气泡与失败重试）。图片先经客户端压缩，绕过 2MB 上限。 */
  async function sendFile(file: File) {
    const isImage = file.type.startsWith("image/");
    const contentType = isImage ? "image" : "file";
    const localId = `local-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;

    // 客户端预检：文件扩展名是否在允许范围内
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!ALLOWED_FILE_EXTENSIONS.includes(ext)) {
      const placeholder: FilePayload = {
        url: "",
        name: file.name || "file",
        size: file.size,
        mime: file.type || null,
      };
      pushOptimistic(localId, JSON.stringify(placeholder), contentType);
      setSendStates((p) => ({ ...p, [localId]: "failed" }));
      setSendErrors((p) => ({ ...p, [localId]: t("error.upload.unsupported") + ALLOWED_FILE_EXTENSIONS.join(", ") }));
      return;
    }

    const placeholder: FilePayload = {
      url: "",
      name: file.name || "file",
      size: file.size,
      mime: file.type || null,
    };
    pushOptimistic(localId, JSON.stringify(placeholder), contentType);
    setSendStates((p) => ({ ...p, [localId]: "sending" }));
    try {
      let toUpload: File | Blob = file;
      let uploadName = file.name || undefined;
      if (isImage) {
        const { blob, mime } = await compressImage(file);
        toUpload = blobToFile(blob, file.name || "image", mime);
        uploadName = (toUpload as File).name;
      }
      const up = await uploadFile<FilePayload>(
        `/groups/${groupIdRef.current}/uploads`,
        toUpload,
        uploadName
      );
      await sendPayload(JSON.stringify(up), contentType, localId);
    } catch (e) {
      setSendStates((p) => ({ ...p, [localId]: "failed" }));
      const msg = e instanceof ApiError ? e.message : t("error.upload.failed");
      setSendErrors((p) => ({ ...p, [localId]: msg }));
    }
  }

  function retry(m: Message) {
    // 文件/图片消息：如果 URL 为空说明上传未完成，不能直接重发消息
    if (m.content_type === "file" || m.content_type === "image") {
      const p = parseFilePayload(m.content);
      if (!p?.url) {
        // 移除这条无效消息，用户需要重新选择文件发送
        setMessages((prev) => prev.filter((msg) => msg.id !== m.id));
        setSendStates((prev) => {
          const { [m.id]: _drop, ...rest } = prev;
          return rest;
        });
        setSendErrors((prev) => {
          const { [m.id]: _drop, ...rest } = prev;
          return rest;
        });
        return;
      }
    }
    sendPayload(m.content, m.content_type, m.id, m.reply_to);
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length === 0) return; // 纯文本走默认粘贴行为
    e.preventDefault();
    files.forEach((f) => sendFile(f));
  }

  function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    files.forEach((f) => sendFile(f));
    e.target.value = "";
  }

  /** Markdown 工具栏：包裹选中文本 */
  function mdWrap(before: string, after = before) {
    const el = textareaRef.current;
    if (!el) return;
    const s = el.selectionStart ?? input.length;
    const e = el.selectionEnd ?? input.length;
    const selected = input.slice(s, e);
    const next = input.slice(0, s) + before + selected + after + input.slice(e);
    setInput(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(s + before.length, s + before.length + selected.length);
    });
  }

  /** Markdown 工具栏：在当前行行首加前缀（列表/引用块） */
  function mdLine(prefix: string) {
    const el = textareaRef.current;
    if (!el) return;
    const s = el.selectionStart ?? input.length;
    const lineStart = input.lastIndexOf("\n", Math.max(0, s - 1)) + 1;
    const next = input.slice(0, lineStart) + prefix + input.slice(lineStart);
    setInput(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(s + prefix.length, s + prefix.length);
    });
  }

  /** Markdown 工具栏：标题（H1-H4）。行首已有标题前缀则替换；同级再点则取消 */
  function mdHeading(level: 1 | 2 | 3 | 4) {
    const el = textareaRef.current;
    if (!el) return;
    const s = el.selectionStart ?? input.length;
    const lineStart = input.lastIndexOf("\n", Math.max(0, s - 1)) + 1;
    const prefix = "#".repeat(level) + " ";
    const rest = input.slice(lineStart);
    const m = rest.match(/^(#{1,4})\s/);
    let next: string;
    let delta: number;
    if (m && m[1].length === level) {
      next = input.slice(0, lineStart) + rest.slice(m[0].length);
      delta = -m[0].length;
    } else if (m) {
      next = input.slice(0, lineStart) + prefix + rest.slice(m[0].length);
      delta = prefix.length - m[0].length;
    } else {
      next = input.slice(0, lineStart) + prefix + rest;
      delta = prefix.length;
    }
    setInput(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = Math.max(0, s + delta);
      el.setSelectionRange(pos, pos);
    });
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value;
    setInput(value);
    setArmedMention(null);
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? value.length;
    const before = value.slice(0, cursor);
    const m = before.match(/@([^\s@]*)$/);
    if (m) {
      setMentionQuery(m[1]);
      setMentionOpen(true);
      setMentionIndex(0);
    } else {
      setMentionOpen(false);
    }
  }

  function chooseMention(c: Candidate) {
    const el = textareaRef.current;
    const value = input;
    const cursor = el?.selectionStart ?? value.length;
    const before = value.slice(0, cursor);
    const after = value.slice(cursor);
    // 带 3 个尾随空格作为视觉/排版间隔；空格在删除时不单独删除（见 handleKeyDown）
    const newBefore = before.replace(/@[^\s@]*$/, `@${c.name}   `);
    setInput(newBefore + after);
    setMentionOpen(false);
    requestAnimationFrame(() => {
      el?.focus();
      const pos = newBefore.length;
      el?.setSelectionRange(pos, pos);
    });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // @快速删除（两段式）：
    // 情况1：光标紧贴 @名字 末尾 → 第一次置灰，第二次删除整个 @名字
    // 情况2：光标在 @名字 后 1~3 个空格之后 → 空格不单独删除，第一次直接置灰
    //        @名字（含尾随空格），第二次连同空格一起删除
    if (e.key === "Backspace") {
      const el = textareaRef.current;
      const pos = el?.selectionStart ?? 0;
      const selEnd = el?.selectionEnd ?? 0;
      if (pos === selEnd && pos > 0) {
        const ranges = findMentionRanges(input);
        const direct = ranges.find((r) => r.end === pos);
        const viaSpace = !direct
          ? ranges.find((r) => r.end < pos && pos - r.end <= 3 && /^ +$/.test(input.slice(r.end, pos)))
          : undefined;
        const hit = direct ?? viaSpace;
        if (hit) {
          e.preventDefault();
          setMentionOpen(false);
          const deleteEnd = viaSpace ? pos : hit.end;
          if (armedMention && armedMention.start === hit.start && armedMention.end === deleteEnd) {
            const next = input.slice(0, hit.start) + input.slice(deleteEnd);
            setInput(next);
            setArmedMention(null);
            requestAnimationFrame(() => {
              el?.setSelectionRange(hit.start, hit.start);
            });
          } else {
            setArmedMention({ start: hit.start, end: deleteEnd });
          }
          return;
        }
      }
      setArmedMention(null);
    } else {
      setArmedMention(null);
    }

    if (mentionOpen && filtered.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % filtered.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIndex((i) => (i - 1 + filtered.length) % filtered.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        // IME 候选上屏优先：composition 期间的 Enter/Tab 由输入法消化，不选 mention
        if (e.nativeEvent.isComposing || (e as unknown as { keyCode?: number }).keyCode === 229) {
          return;
        }
        e.preventDefault();
        chooseMention(filtered[mentionIndex]);
        return;
      }
      if (e.key === "Escape") {
        setMentionOpen(false);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      // IME 输入法处理：中文输入法候选英文/拼音时按 Enter 是「确认上屏」，
      // 不是「发送消息」。composition 期间的 Enter 事件 isComposing=true（或
      // keyCode=229，老浏览器兜底），此处直接放行让输入法消化，不触发发送。
      if (e.nativeEvent.isComposing || (e as unknown as { keyCode?: number }).keyCode === 229) {
        return;
      }
      e.preventDefault();
      handleSend();
    }
  }

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    // 上拉加载更多历史
    if (el.scrollTop < 40 && !loadingHistory) {
      loadOlder(group.id);
    }
    // 检测是否接近底部（阈值 80px）：在底部附近即视为"回到底部"，重置新消息计数
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom) {
      userScrolledUpRef.current = false;
      setNewMsgCount(0);
    } else {
      userScrolledUpRef.current = true;
    }
  };

  // 当前用户是否有邀请权限（invite_policy = owner_manager_only 时仅群主/管理员）
  const canInvite =
    group.invite_policy === "all_members" ||
    group.my_role === "owner" ||
    group.my_role === "manager";

  return (
    <div className="flex min-w-0 flex-1 flex-col min-h-0">
      {/* Header */}
      <div className="flex h-16 items-center justify-between border-b border-ink-100 bg-white px-5">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              aria-label={t("common.close")}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-ink-500 transition-colors duration-instant hover:bg-ink-50 hover:text-ink-900"
            >
              <span className="text-xl leading-none">←</span>
            </button>
          )}
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-agent-50 text-base font-bold text-ink-900">
            {group.name.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h2 className="truncate font-bold text-ink-900">{group.name}</h2>
            {group.topic && <p className="truncate text-xs text-ink-500">{group.topic}</p>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {/* 群里除自己外没有其他成员时，引导添加群成员（无邀请权限则不展示） */}
          {groupMembers.length === 0 && canInvite && (
            <Button variant="ghost" onClick={onAddMember}>
              <Icon name="plus" size={16} />
              {t("group.addMember")}
            </Button>
          )}
          <Button variant="ghost" onClick={onOpenSettings}>
            <Icon name="settings" size={16} />
            {t("chat.settings")}
          </Button>
        </div>
      </div>

      {/* Messages */}
      <div className="relative flex-1 min-h-0">
        {/* 新消息提示浮层 */}
        {newMsgCount > 0 && (
          <button
            onClick={() => {
              scrollToBottom();
            }}
            className="absolute right-5 top-3 z-10 flex items-center gap-1.5 rounded-full bg-[#FFD666] px-3.5 py-1.5 text-xs font-bold text-ink-900 shadow-[0_2px_12px_rgba(255,214,102,0.4)] transition-all duration-fast hover:bg-[#ffe08a] active:scale-95"
          >
            {newMsgCount} {t("chat.newMessages")}
            <span className="text-[10px]">↓</span>
          </button>
        )}
        <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-y-auto bg-white px-5 py-4">
        {loadingHistory && (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        )}
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-bubble border border-ink-100 bg-white text-ink-900 shadow-card">
              <Icon name="chat" size={26} />
            </div>
            <p className="text-lg font-bold text-ink-900">{t("empty.messages.title")}</p>
            <p className="max-w-md text-sm leading-relaxed text-ink-500">{t("empty.messages.desc")}</p>
            {canInvite && (
              <div className="mt-1">
                <Button onClick={onAddMember}>
                  <Icon name="plus" size={15} />
                  {t("group.addMember")}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-1">
            {messages.map((m) => (
              <MessageRow
                key={m.id}
                message={m}
                user={user}
                isSelf={m.author.id === user?.id}
                animate={animIds.has(m.id)}
                sendState={sendStates[m.id]}
                sendError={sendErrors[m.id]}
                mentionHints={mentionHints}
                memberNames={memberNames}
                onRetry={() => retry(m)}
                onQuote={() => {
                  setReplyTarget(m);
                  // 引用消息时自动在输入框加上 @作者，便于对方收到 @ 提醒；
                  // 跳过：引用自己、系统消息、输入框已含该 @ 的情况
                  const authorName = memberNames.get(m.author.id) ?? m.author?.name ?? "";
                  const isSystemMsg = isSystem(m.author?.id);
                  const isSelfMsg = m.author?.id === user?.id;
                  if (authorName && !isSystemMsg && !isSelfMsg) {
                    setInput((prev) => {
                      const tag = `@${authorName}`;
                      // 已含完整 @ 提及（后非字母数字下划线边界）则跳过，避免重复
                      const re = new RegExp(`@${escapeRegex(authorName)}(?![A-Za-z0-9_])`);
                      if (re.test(prev)) return prev;
                      // 开头插入，原有内容前补一个空格分隔（若原本非空）
                      const next = prev ? `${tag} ${prev.replace(/^\s+/, "")}` : `${tag} `;
                      return next;
                    });
                  }
                  requestAnimationFrame(() => {
                    const el = textareaRef.current;
                    if (!el) return;
                    el.focus();
                    // 光标放到末尾，方便继续输入
                    const end = el.value.length;
                    el.setSelectionRange(end, end);
                  });
                }}
                onToggleReaction={(code) => toggleReaction(m, code)}
                onImageClick={(url, name) => setLightbox({ url, name })}
              />
            ))}
          </div>
        )}
      </div>
      </div>

      {/* Composer */}
      <form onSubmit={handleSend} className="relative border-t border-ink-100 bg-white px-4 py-3">
        {mentionOpen && filtered.length > 0 && (
          <div
            ref={mentionListRef}
            className="absolute bottom-full left-4 mb-2 max-h-64 w-64 origin-bottom animate-grow-up overflow-y-auto rounded-bubble border border-ink-100 bg-white py-1 shadow-float"
          >
            {(() => {
              let idx = 0;
              return mentionGroups.map((g) => (
                <div key={g.label}>
                  <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wide text-ink-400">
                    {g.label}
                  </p>
                  {g.items.map((c) => {
                    const i = idx++;
                    return (
                      <button
                        key={`${c.kind}:${c.id ?? c.name}`}
                        type="button"
                        data-mention-idx={i}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          chooseMention(c);
                        }}
                        onMouseEnter={() => setMentionIndex(i)}
                        className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors duration-instant ${
                          i === mentionIndex ? "bg-ink-50" : ""
                        }`}
                      >
                        <MentionAvatar c={c} />
                        <span className="min-w-0 truncate font-bold text-ink-900">@{c.name}</span>
                      </button>
                    );
                  })}
                </div>
              ));
            })()}
          </div>
        )}
        {/* 引用预览条 */}
        {replyTarget && (
          <div className="mb-2 flex items-center gap-2 rounded-bubble border border-ink-100 bg-ink-50 px-3 py-2">
            <Icon name="quote" size={14} className="shrink-0 text-ink-400" />
            <div className="min-w-0 flex-1 truncate text-xs">
              <span className="font-bold text-ink-600">{memberNames.get(replyTarget.author.id) ?? replyTarget.author.name}</span>
              <span className="ml-1.5 text-ink-500">
                {quotePreview(replyTarget.content, replyTarget.content_type, t)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setReplyTarget(null)}
              title={t("common.cancel")}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-ink-100 hover:text-ink-900"
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        )}
        {/* Markdown 工具栏：输入框上方，左对齐 */}
        {mdMode && (
          <div className="mb-1.5 flex items-center gap-0.5">
            <ToolbarBtn label="H1" title={t("md.h1")} onClick={() => mdHeading(1)} />
            <ToolbarBtn label="H2" title={t("md.h2")} onClick={() => mdHeading(2)} />
            <ToolbarBtn label="H3" title={t("md.h3")} onClick={() => mdHeading(3)} />
            <ToolbarBtn label="H4" title={t("md.h4")} onClick={() => mdHeading(4)} />
            <span className="mx-1.5 h-4 w-px bg-ink-100" />
            <ToolbarBtn icon="bold" title={t("md.bold")} onClick={() => mdWrap("**")} />
            <ToolbarBtn icon="italic" title={t("md.italic")} onClick={() => mdWrap("*")} />
            <ToolbarBtn icon="strike" title={t("md.strike")} onClick={() => mdWrap("~~")} />
            <ToolbarBtn icon="code" title={t("md.code")} onClick={() => mdWrap("`")} />
            <ToolbarBtn icon="link" title={t("md.link")} onClick={() => mdWrap("[", "](https://)")} />
            <ToolbarBtn icon="list" title={t("md.list")} onClick={() => mdLine("- ")} />
            <ToolbarBtn icon="quote" title={t("md.quote")} onClick={() => mdLine("> ")} />
            <span className="mx-1.5 h-4 w-px bg-ink-100" />
            <ToolbarBtn
              icon="eye"
              title={mdPreview ? t("composer.backToEdit") : t("composer.preview")}
              active={mdPreview}
              onClick={() => setMdPreview((v) => !v)}
            />
          </div>
        )}
        {/* 输入框：文件/图片/Markdown/发送按钮都在框内底部（左：格式按钮，右：发送） */}
        <div className="rounded-bubble border border-ink-100 bg-white transition-all duration-fast focus-within:border-ink-900 focus-within:shadow-focus">
          {mdMode && mdPreview ? (
            /* Markdown 预览：与编辑态同高（默认高度的 4 倍） */
            <div className="h-60 overflow-y-auto px-4 py-2.5">
              {input.trim() ? (
                <MarkdownView source={input} />
              ) : (
                <span className="text-sm leading-5 text-ink-300">{t("chat.input.placeholder")}</span>
              )}
            </div>
          ) : (
            <div className="relative">
              {/* 高亮层：与 textarea 完全同构，负责把 @提及 渲染成与消息气泡一致的样式 */}
              <div
                ref={backdropRef}
                aria-hidden
                className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-4 py-2.5 text-sm leading-5 text-ink-900"
              >
                {renderComposerContent(input, findMentionRanges(input), armedMention)}
              </div>
              <textarea
                ref={textareaRef}
                value={input}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onScroll={(e) => {
                  if (backdropRef.current) {
                    backdropRef.current.scrollTop = (e.target as HTMLTextAreaElement).scrollTop;
                  }
                }}
                rows={1}
                placeholder={t("chat.input.placeholder")}
                className={`relative w-full resize-none bg-transparent px-4 py-2.5 text-sm leading-5 text-transparent caret-ink-900 outline-none selection:bg-ink-100 selection:text-transparent placeholder:text-ink-300 ${
                  mdMode ? "" : "max-h-40"
                }`}
              />
            </div>
          )}
          {/* 框内底部工具栏：左侧 文件/图片/Markdown，右侧发送 */}
          <div className="flex items-center justify-between px-3 pb-2 pt-0.5">
            <div className="flex items-center gap-0.5">
              <ToolbarBtn icon="file" title={t("composer.file")} onClick={() => fileInputRef.current?.click()} />
              <ToolbarBtn icon="image" title={t("composer.image")} onClick={() => imageInputRef.current?.click()} />
              <ToolbarBtn
                icon="markdown"
                title={t("composer.markdown")}
                active={mdMode}
                onClick={() => {
                  setMdMode((v) => !v);
                  setMdPreview(false);
                }}
              />
            </div>
            <button
              type="submit"
              disabled={sending || !input.trim()}
              title={t("chat.send")}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-ink-900 text-white transition-all duration-instant ease-smooth hover:opacity-85 active:scale-90 disabled:cursor-not-allowed disabled:opacity-30"
            >
              <Icon name="send" size={15} />
            </button>
          </div>
        </div>
        <input ref={fileInputRef} type="file" hidden onChange={onPickFile} />
        <input ref={imageInputRef} type="file" accept="image/*" hidden onChange={onPickFile} />
      </form>

      {/* 图片大图预览 */}
      <ImageLightbox
        url={lightbox?.url ?? null}
        name={lightbox?.name}
        onClose={() => setLightbox(null)}
      />
    </div>
  );
}

/** 工具栏小图标按钮；onMouseDown 阻止默认行为以保住输入框焦点/选区。
 *  传 label 时渲染文本按钮（如 H1-H4），否则渲染图标 */
function ToolbarBtn({
  icon,
  label,
  title,
  active,
  onClick,
}: {
  icon?: IconName;
  label?: string;
  title: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex h-8 min-w-8 items-center justify-center rounded-lg px-1 transition-colors duration-instant ${
        active ? "bg-ink-900 text-white" : "text-ink-500 hover:bg-ink-50 hover:text-ink-900"
      }`}
    >
      {label ? <span className="text-xs font-bold">{label}</span> : <Icon name={icon!} size={16} />}
    </button>
  );
}

/** 解析文件/图片消息的 JSON content，兼容非 JSON 的旧数据 */
function parseFilePayload(content: string): FilePayload | null {
  try {
    const p = JSON.parse(content);
    if (p && typeof p === "object" && typeof p.url === "string") return p as FilePayload;
    return null;
  } catch {
    return null;
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 引用摘要：按消息格式适配（图片→[图片]，文件→[文件] 名称，其余取单行截断） */
function quotePreview(
  content: string,
  contentType: string,
  t: (k: TranslationKey) => string
): string {
  if (contentType === "image") return t("quote.image");
  if (contentType === "file") {
    const p = parseFilePayload(content);
    return `${t("quote.file")} ${p?.name ?? ""}`.trim();
  }
  const oneLine = content.replace(/\s+/g, " ").trim();
  return oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine;
}

/** 气泡内的引用块：按格式适配展示 */
function QuoteBlock({ snippet, memberNames }: { snippet: ReplySnippet; memberNames: Map<string, string> }) {
  const t = useI18n((s) => s.t);
  const authorName = memberNames.get(snippet.author_id) ?? snippet.author_name;
  const img =
    snippet.content_type === "image" ? parseFilePayload(snippet.content) : null;
  return (
    <div className="mb-1.5 flex items-center gap-2 rounded-lg border-l-2 border-ink-200 bg-ink-50 px-2.5 py-1.5">
      {img?.url && (
        <img
          src={img.url}
          alt={img.name}
          className="h-8 w-8 shrink-0 rounded object-cover"
          loading="lazy"
        />
      )}
      <div className="min-w-0 text-xs leading-4">
        <span className="font-bold text-ink-600">{authorName}</span>
        <p className="truncate text-ink-500">
          {quotePreview(snippet.content, snippet.content_type, t)}
        </p>
      </div>
    </div>
  );
}

/** 按 content_type 渲染消息正文 */
function MessageContent({
  message,
  user,
  mentionHints,
  uploading,
  onImageClick,
}: {
  message: Message;
  user: Principal | null;
  mentionHints: MentionHint[];
  uploading: boolean;
  onImageClick: (url: string, name?: string) => void;
}) {
  if (message.content_type === "markdown") {
    return (
      <MarkdownView
        source={message.content}
        mentions={message.mentions}
        mentionHints={mentionHints}
        user={user}
      />
    );
  }
  if (message.content_type === "image") {
    const p = parseFilePayload(message.content);
    if (!p) return <>{message.content}</>;
    if (!p.url) {
      // 上传中的乐观气泡
      return (
        <div className="flex h-32 w-48 items-center justify-center rounded-lg bg-ink-100 text-ink-400">
          {uploading ? <Spinner /> : <Icon name="image" size={22} />}
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={() => onImageClick(p.url, p.name)}
        title={p.name}
        className="block cursor-zoom-in overflow-hidden rounded-lg transition-transform duration-instant hover:opacity-90"
      >
        <img
          src={p.url}
          alt={p.name}
          className="max-h-60 max-w-60 rounded-lg object-cover"
          loading="lazy"
        />
      </button>
    );
  }
  if (message.content_type === "file") {
    const p = parseFilePayload(message.content);
    if (!p) return <>{message.content}</>;
    return (
      <a
        href={p.url || undefined}
        download={p.name}
        className="flex min-w-44 items-center gap-2.5 rounded-lg border border-ink-100 bg-white px-3 py-2 transition-colors duration-instant hover:border-ink-300"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-500">
          <Icon name="file" size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-bold text-ink-900">{p.name}</span>
          <span className="block text-xs text-ink-400">
            {uploading ? "…" : formatSize(p.size)}
          </span>
        </span>
        {p.url && <Icon name="download" size={15} className="shrink-0 text-ink-400" />}
      </a>
    );
  }
  return <>{renderMentionContent(message.content, message.mentions, mentionHints, user)}</>;
}

/** 输入框高亮层渲染：@提及 使用与消息气泡一致的粉色；待删除状态的提及置灰。
 *  注意：span 必须与 textarea 保持完全相同的排版量度（同字重、不加 padding），
 *  视觉上的留白通过 box-shadow 光晕实现（不影响文字宽度，光标不错位）。 */
function renderComposerContent(
  text: string,
  ranges: { start: number; end: number }[],
  armed: { start: number; end: number } | null
): React.ReactNode {
  if (ranges.length === 0) return text;
  const parts: React.ReactNode[] = [];
  let last = 0;
  ranges.forEach((r, i) => {
    if (r.start > last) parts.push(text.slice(last, r.start));
    const isArmed = !!armed && armed.start === r.start;
    // 置灰区间覆盖到 armed.end（含尾随空格），与第二段删除的范围一致
    const sliceEnd = isArmed && armed ? Math.max(r.end, armed.end) : r.end;
    parts.push(
      <span
        key={i}
        className={`rounded-[4px] ${isArmed ? "text-ink-400" : "text-pop-pink"}`}
        style={{
          backgroundColor: isArmed ? "#ECECEF" : "rgba(232,74,138,0.08)",
          boxShadow: isArmed
            ? "0 0 0 3px #ECECEF"
            : "0 0 0 3px rgba(232,74,138,0.08)",
        }}
      >
        {text.slice(r.start, sliceEnd)}
      </span>
    );
    last = sliceEnd;
  });
  if (last < text.length) parts.push(text.slice(last));
  // 末尾换行时补一个空字符，保持高亮层与 textarea 高度一致
  if (text.endsWith("\n")) parts.push(" ");
  return parts;
}

function renderMentionContent(
  content: string,
  mentions: Mention[] | null | undefined,
  hints: MentionHint[],
  user: Principal | null
): React.ReactNode {
  // 高亮来源：①消息自带的 mentions 元数据；②按当前群成员名单兜底匹配
  // （对方/智能体直接发送含「@名字」的文本但未携带元数据时也能高亮）。
  // @我 的提及用橙色，其余用粉色。
  const entries = buildMentionEntries(mentions, hints, user);
  return renderMentionText(content, entries);
}

/** 兜底判断：消息没有 mentions 元数据时，正文里出现「@我的名字」也视为提及我 */
function contentMentionsMe(content: string, user: Principal | null): boolean {
  if (!user?.name) return false;
  const re = new RegExp(`@${escapeRegex(user.name)}(?![A-Za-z0-9_])`);
  return re.test(content);
}

function isMentioned(mentions: Mention[] | null | undefined, user: Principal | null): boolean {
  if (!mentions || !user) return false;
  return mentions.some(
    (m) =>
      m.kind === "all" ||
      (m.kind === "all_agents" && user.typ === "agent") ||
      (m.kind === "all_people" && user.typ === "human") ||
      (m.kind === "member" && m.id === user.id)
  );
}

function MentionAvatar({ c }: { c: Candidate }) {
  if (c.kind === "member" && c.id) {
    return <Avatar id={c.id} name={c.name} platform={c.platform} size={24} />;
  }
  // @all 系列：绘制的图标头像
  const conf: Record<string, { icon: "contacts" | "agent" | "human"; bg: string; fg: string }> = {
    all: { icon: "contacts", bg: "#ECECEF", fg: "#4A4E59" },
    all_agents: { icon: "agent", bg: "#EFE9FF", fg: "#8F6BFF" },
    all_people: { icon: "human", bg: "#E0F4F6", fg: "#00A8BC" },
  };
  const { icon, bg, fg } = conf[c.kind] ?? conf.all;
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full"
      style={{ width: 24, height: 24, backgroundColor: bg, color: fg }}
    >
      <Icon name={icon} size={14} />
    </span>
  );
}

/** Backend timestamps are UTC ISO without a timezone suffix — parse as UTC. */
function formatMsgTime(createdAt: string): string {
  const iso = /Z|[+-]\d{2}:?\d{2}$/.test(createdAt) ? createdAt : `${createdAt}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return hm;
  const sameYear = d.getFullYear() === now.getFullYear();
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return sameYear ? `${md} ${hm}` : `${d.getFullYear()}-${md} ${hm}`;
}

function MessageRow({
  message,
  user,
  isSelf,
  animate,
  sendState,
  sendError,
  mentionHints,
  memberNames,
  onRetry,
  onQuote,
  onToggleReaction,
  onImageClick,
}: {
  message: Message;
  user: Principal | null;
  isSelf: boolean;
  animate: boolean;
  sendState: SendState;
  sendError?: string;
  mentionHints: MentionHint[];
  memberNames: Map<string, string>;
  onRetry: () => void;
  onQuote: () => void;
  onToggleReaction: (code: ReactionCode) => void;
  onImageClick: (url: string, name?: string) => void;
}) {
  const t = useI18n((s) => s.t);
  const [pickerOpen, setPickerOpen] = useState(false);
  const system = isSystem(message.author.id);
  const authorName = memberNames.get(message.author.id) ?? message.author.name;

  if (system) {
    return (
      <div className={`my-1 flex justify-center ${animate ? "animate-fade-in" : ""}`}>
        <span className="rounded-full border border-ink-100 bg-white px-3 py-1 text-xs text-ink-500">
          {message.content}
          <span className="ml-2 text-ink-300">{formatMsgTime(message.created_at)}</span>
        </span>
      </div>
    );
  }

  const mentioned =
    isMentioned(message.mentions, user) || contentMentionsMe(message.content, user);
  const failed = sendState === "failed";

  return (
    <div
      className={`group flex gap-2.5 py-1 ${isSelf ? "flex-row-reverse" : ""} ${
        animate ? "animate-msg-in" : ""
      } ${failed ? "animate-shake" : ""}`}
    >
      <Avatar id={message.author.id} name={authorName} platform={message.author.platform} size={36} />
      <div className={`flex min-w-0 max-w-[70%] flex-col ${isSelf ? "items-end" : "items-start"}`}>
        <div className="mb-0.5 flex items-center gap-2 px-1">
          <span className="min-w-0 truncate text-xs font-bold text-ink-500">{authorName}</span>
          {message.author.typ === "agent" && (
            <span className="shrink-0 whitespace-nowrap rounded-full bg-agent-500 px-1.5 text-[10px] font-bold text-white">
              {t("member.type.agent")}
            </span>
          )}
          <span className="shrink-0 whitespace-nowrap text-[10px] text-ink-300">{formatMsgTime(message.created_at)}</span>
        </div>
        <div
          className={`min-w-0 max-w-full whitespace-pre-wrap break-words rounded-bubble px-3.5 py-2 text-sm leading-relaxed ${
            isSelf
              ? "rounded-tr-md bg-[#f3f3f7] text-ink-900"
              : "rounded-tl-md border border-ink-100 bg-white text-ink-900"
          } ${mentioned ? "border border-pop-pink shadow-mention" : ""}`}
        >
          {message.reply_to_message && <QuoteBlock snippet={message.reply_to_message} memberNames={memberNames} />}
          <MessageContent
            message={message}
            user={user}
            mentionHints={mentionHints}
            uploading={sendState === "sending"}
            onImageClick={onImageClick}
          />
        </div>
        {/* 表情行：位于消息内容最底部一行，与消息体左对齐（自己消息靠右对齐气泡） */}
        {(message.reactions?.length ?? 0) > 0 && (
          <div className={`mt-1 flex flex-wrap gap-1 ${isSelf ? "justify-end" : "justify-start"}`}>
            {message.reactions!.map((r) => {
              const code = r.reaction as ReactionCode;
              const shownUsers = r.users.slice(0, 3);
              return (
                <button
                  key={r.reaction}
                  type="button"
                  onClick={() => onToggleReaction(code)}
                  title={`${t(`reaction.${code}` as TranslationKey)} · ${r.names.join("、")}`}
                  className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs transition-colors duration-instant ${
                    r.mine
                      ? "border-pop-pink bg-pop-pink/10 text-ink-900"
                      : "border-ink-100 bg-white text-ink-500 hover:border-ink-300 hover:text-ink-900"
                  }`}
                >
                  <ReactionGlyph code={r.reaction} size={13} />
                  {/* 点赞者头像（最多 3 个，叠放），悬停可见完整名单 */}
                  <span className="flex items-center">
                    {shownUsers.map((u, i) => (
                      <span
                        key={u.id}
                        className={i > 0 ? "-ml-1.5 ring-2 ring-white rounded-full" : ""}
                      >
                        <Avatar id={u.id} name={u.name} platform={u.platform} size={14} />
                      </span>
                    ))}
                  </span>
                  <span className="font-bold">{r.count}</span>
                </button>
              );
            })}
          </div>
        )}
        {sendState && (
          <div className="mt-1 flex items-center gap-1.5 px-1 text-xs">
            {failed ? (
              <>
                <span className="max-w-48 truncate font-bold text-pop-red">{sendError || t("error.network")}</span>
                {!sendError && (
                  <button
                    onClick={onRetry}
                    className="font-bold text-ink-900 underline decoration-pop-pink decoration-2 underline-offset-2 hover:text-pop-pink"
                  >
                    ↻
                  </button>
                )}
              </>
            ) : (
              <span className="flex items-center gap-1 text-ink-400">
                <span className="h-1.5 w-1.5 animate-dot-bounce rounded-full bg-ink-400" />
              </span>
            )}
          </div>
        )}
      </div>
      {/* 悬停显示的消息操作：表情、引用 */}
      <div className="relative mt-7 flex shrink-0 flex-col items-center opacity-0 transition-opacity duration-instant group-hover:opacity-100">
        <div className="flex">
          <button
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            title={t("reaction.add")}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-300 hover:bg-ink-50 hover:text-ink-900"
          >
            <Icon name="smile" size={14} />
          </button>
          <button
            type="button"
            onClick={onQuote}
            title={t("quote.action")}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-300 hover:bg-ink-50 hover:text-ink-900"
          >
            <Icon name="quote" size={14} />
          </button>
        </div>
        {pickerOpen && (
          <>
            {/* 点击遮罩关闭选择器 */}
            <div className="fixed inset-0 z-10" onClick={() => setPickerOpen(false)} />
            <div className="absolute bottom-full z-20 mb-1 flex gap-0.5 rounded-bubble border border-ink-100 bg-white p-1 shadow-float">
              {REACTION_CODES.map((code) => {
                const mine = message.reactions?.find((r) => r.reaction === code)?.mine ?? false;
                return (
                  <button
                    key={code}
                    type="button"
                    title={t(`reaction.${code}` as TranslationKey)}
                    onClick={() => {
                      setPickerOpen(false);
                      onToggleReaction(code);
                    }}
                    className={`flex h-8 w-8 items-center justify-center rounded-lg leading-none transition-colors duration-instant hover:bg-ink-50 ${
                      mine ? "bg-pop-pink/10" : ""
                    }`}
                  >
                    <ReactionGlyph code={code} size={18} />
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
