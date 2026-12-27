import { useI18n } from "../i18n";
import type { TranslationKey } from "../i18n/zh";
import { avatarColor } from "../lib/avatar";
import { Icon } from "./Icon";
import type { InboxGroup } from "../lib/types";

type LastMessage = NonNullable<InboxGroup["last_message"]>;

/** 会话列表的最新消息略写：图片→[图片]，文件→[文件] 名称，其余取单行截断；系统消息只显示内容 */
function lastMessageExcerpt(m: LastMessage, t: (k: TranslationKey) => string): string {
  let body: string;
  if (m.content_type === "image") {
    body = t("quote.image");
  } else if (m.content_type === "file") {
    let name = "";
    try {
      name = JSON.parse(m.content)?.name ?? "";
    } catch {
      /* ignore */
    }
    body = `${t("quote.file")} ${name}`.trim();
  } else {
    body = m.content.replace(/\s+/g, " ").trim();
  }
  if (body.length > 30) body = `${body.slice(0, 30)}…`;
  if (m.author_id === "system") return body;
  return `${m.author_name}: ${body}`;
}

interface SidebarProps {
  inbox: InboxGroup[];
  activeId?: string;
  onSelect: (gid: string) => void;
  onNewGroup: () => void;
}

export function Sidebar({ inbox, activeId, onSelect, onNewGroup }: SidebarProps) {
  const t = useI18n((s) => s.t);

  return (
    <div className="flex min-w-0 flex-1 animate-panel-slide flex-col border-r border-ink-100 bg-white md:w-72 md:flex-none">
      <div className="hidden md:flex items-center justify-between px-4 py-4">
        <h2 className="text-sm font-bold uppercase tracking-wide text-ink-500">
          {t("nav.groups")}
        </h2>
        <button
          onClick={onNewGroup}
          title={t("nav.newGroup")}
          className="flex h-8 w-8 items-center justify-center rounded-[10px] border border-ink-100 bg-ink-50 text-ink-900 transition-all duration-instant ease-smooth hover:border-ink-900 active:scale-95"
        >
          <Icon name="plus" size={15} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {inbox.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-3 py-10 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-bubble border border-ink-100 bg-ink-50 text-ink-500">
              <Icon name="chat" size={22} />
            </div>
            <p className="text-sm text-ink-500">{t("empty.groups")}</p>
            <button
              onClick={onNewGroup}
              className="rounded-[10px] bg-ink-900 px-4 py-2 text-sm font-bold text-white transition-all duration-instant ease-smooth hover:opacity-85 active:scale-95"
            >
              {t("empty.groups.action")}
            </button>
          </div>
        ) : (
          inbox.map((g) => {
            const active = activeId === g.group_id;
            return (
              <button
                key={g.group_id}
                onClick={() => onSelect(g.group_id)}
                className={`mb-1 flex w-full items-center gap-3 rounded-[12px] border px-3 py-2.5 text-left transition-all duration-fast ease-smooth ${
                  active
                    ? "border-ink-900 bg-ink-50"
                    : "border-transparent hover:bg-ink-50"
                }`}
              >
                {/* 左：群头像 */}
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base font-bold text-ink-900"
                  style={{ backgroundColor: avatarColor(g.group_id) }}
                >
                  {g.name.slice(0, 1).toUpperCase()}
                </div>
                {/* 右：群信息（第一行 群名+未读数，第二行 最新消息略写） */}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-sm font-bold text-ink-900">{g.name}</p>
                    {g.unread_count > 0 && (
                      <span
                        key={g.unread_count}
                        className="flex h-5 min-w-5 shrink-0 animate-badge-pop items-center justify-center rounded-full bg-pop-red px-1.5 text-xs font-bold text-white"
                      >
                        {g.unread_count}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-xs text-ink-500">
                    {g.last_message ? lastMessageExcerpt(g.last_message, t) : " "}
                  </p>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
