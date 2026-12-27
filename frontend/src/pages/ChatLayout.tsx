import { useEffect, useState, useMemo } from "react";
import { Link } from "react-router-dom";
import { http } from "../api/client";
import { useAuth } from "../store/auth";
import { useI18n } from "../i18n";
import { Spinner } from "../components/Spinner";
import { Icon, type IconName } from "../components/Icon";
import { Logo } from "../components/Logo";
import { Sidebar } from "../components/Sidebar";
import { ChatView } from "../components/ChatView";
import { GroupSettingsPanel, InviteModal } from "../components/GroupSettingsPanel";
import { ContactsPanel } from "../components/ContactsPanel";
import { NewGroupModal } from "../components/NewGroupModal";
import { BottomTabBar } from "../components/BottomTabBar";
import { AvatarMenu } from "../components/AvatarMenu";
import type { Group, InboxGroup } from "../lib/types";
import { readInboxCache, writeInboxCache, readActiveGroupCache, writeActiveGroupCache } from "../store/inboxCache";

type View = "chat" | "contacts";

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return isMobile;
}

export function ChatLayout() {
  const user = useAuth((s) => s.user);
  const logout = useAuth((s) => s.logout);
  const t = useI18n((s) => s.t);
  const lang = useI18n((s) => s.lang);
  const setLang = useI18n((s) => s.setLang);

  const [view, setView] = useState<View>("chat");
  // 首屏直渲：会话列表先读 localStorage 缓存立即展示，再被轮询结果覆盖
  const [inbox, setInbox] = useState<InboxGroup[]>(() => readInboxCache() ?? []);
  // 首屏直渲：当前打开的群也从缓存读，让 ChatView 立即挂载并触发消息缓存直渲；
  // 后台再拉新数据覆盖（含群被解散/被移除时的修正）
  const [activeGroup, setActiveGroup] = useState<Group | null>(() => readActiveGroupCache());
  // 有 inbox 缓存时跳过 loading 阻塞，首屏立即渲染；无缓存时才转圈
  const [loading, setLoading] = useState(() => readInboxCache() === null);
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  // 「添加群成员」入口：只弹邀请弹窗，不开设置面板
  const [showInvite, setShowInvite] = useState(false);
  // 联系人面板触发状态（按钮在顶栏，弹窗在面板内）
  const [showAddFriend, setShowAddFriend] = useState(false);
  const [showCreateService, setShowCreateService] = useState(false);

  const isMobile = useIsMobile();

  // 移动端总未读数
  const unreadCount = useMemo(
    () => inbox.reduce((sum, g) => sum + g.unread_count, 0),
    [inbox]
  );

  const bottomTabs = useMemo(
    () => [
      { key: "chat", label: t("nav.chat"), icon: "chat" as IconName, badge: unreadCount },
      { key: "contacts", label: t("nav.friends"), icon: "contacts" as IconName },
    ],
    [t, unreadCount]
  );

  function closeChat() {
    setActiveGroup(null);
    writeActiveGroupCache(null);
    setShowSettings(false);
    setShowInvite(false);
  }

  async function refreshInbox() {
    const res = await http.get<{ groups: InboxGroup[] }>("/me/groups");
    applyInbox(res.groups);
  }

  /** 更新会话列表 state，并同步写入 localStorage 缓存 */
  function applyInbox(groups: InboxGroup[]) {
    setInbox(groups);
    writeInboxCache(groups);
  }

  async function openGroup(gid: string) {
    const g = await http.get<Group>(`/groups/${gid}`);
    setActiveGroup(g);
    writeActiveGroupCache(g);
    setView("chat");
    setShowSettings(false);
  }

  async function reloadGroup() {
    let gone = false;
    if (activeGroup) {
      try {
        const g = await http.get<Group>(`/groups/${activeGroup.id}`);
        if (g.status === "active") {
          setActiveGroup(g);
          writeActiveGroupCache(g);
        } else {
          gone = true;
        }
      } catch {
        gone = true;
      }
    }
    try {
      const res = await http.get<{ groups: InboxGroup[] }>("/me/groups");
      applyInbox(res.groups);
      if (gone) {
        setShowSettings(false);
        const first = res.groups[0];
        if (first) {
          try {
            const g = await http.get<Group>(`/groups/${first.group_id}`);
            setActiveGroup(g);
            writeActiveGroupCache(g);
            return;
          } catch {
            /* fall through */
          }
        }
        setActiveGroup(null);
        writeActiveGroupCache(null);
      }
    } catch {
      /* handled by auth redirect */
    }
  }

  useEffect(() => {
    (async () => {
      const hasCache = readInboxCache() !== null;
      if (!hasCache) setLoading(true);
      try {
        const res = await http.get<{ groups: InboxGroup[] }>("/me/groups");
        applyInbox(res.groups);
        const cachedActive = readActiveGroupCache();
        const isMobile = window.matchMedia("(max-width: 767px)").matches;
        if (cachedActive) {
          const stillExists = res.groups.some((g) => g.group_id === cachedActive.id);
          if (!stillExists) {
            setActiveGroup(null);
            writeActiveGroupCache(null);
            // 桌面端缓存群已不存在时，自动打开第一个群
            if (!isMobile) {
              const first = res.groups[0];
              if (first) {
                try {
                  const g = await http.get<Group>(`/groups/${first.group_id}`);
                  setActiveGroup(g);
                  writeActiveGroupCache(g);
                } catch {
                  /* 忽略 */
                }
              }
            }
          } else {
            http
              .get<Group>(`/groups/${cachedActive.id}`)
              .then((g) => {
                if (g.status === "active") {
                  setActiveGroup(g);
                  writeActiveGroupCache(g);
                }
              })
              .catch(() => {});
          }
        } else if (!isMobile && res.groups.length > 0) {
          // 桌面端无缓存时自动打开第一个群；移动端留在列表页
          const g = await http.get<Group>(`/groups/${res.groups[0].group_id}`);
          setActiveGroup(g);
          writeActiveGroupCache(g);
        }
      } catch {
        /* handled by auth redirect */
      } finally {
        if (!hasCache) setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 轮询会话列表
  useEffect(() => {
    const timer = setInterval(() => {
      refreshInbox().catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  if (!user) return null;

  // ========== Mobile Layout ==========
  if (isMobile) {
    return (
      <div className="flex h-full flex-col overflow-hidden bg-white">
        {/* Header — 聊天详情页不显示顶栏（ChatView 自带 Header） */}
        {!(view === "chat" && activeGroup) && (
          <header className="flex h-12 shrink-0 items-center justify-between border-b border-ink-100 bg-white px-4">
            {view === "contacts" ? (
              <>
                <h2 className="text-sm font-bold text-ink-900">{t("nav.contacts")}</h2>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setShowCreateService(true)}
                    title={t("service.add")}
                    className="flex h-8 w-8 items-center justify-center rounded-[10px] text-ink-500 transition-colors duration-instant hover:bg-ink-50 hover:text-ink-900 active:scale-95"
                  >
                    <Icon name="globe" size={17} />
                  </button>
                  <button
                    onClick={() => setShowAddFriend(true)}
                    title={t("nav.addFriend")}
                    className="flex h-8 w-8 items-center justify-center rounded-[10px] text-ink-500 transition-colors duration-instant hover:bg-ink-50 hover:text-ink-900 active:scale-95"
                  >
                    <Icon name="plus" size={17} />
                  </button>
                  <AvatarMenu onLogout={logout} />
                </div>
              </>
            ) : (
              <>
                <h2 className="text-sm font-bold text-ink-900">{t("nav.groups")}</h2>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setShowNewGroup(true)}
                    title={t("nav.newGroup")}
                    className="flex h-8 w-8 items-center justify-center rounded-[10px] text-ink-500 transition-colors duration-instant hover:bg-ink-50 hover:text-ink-900 active:scale-95"
                  >
                    <Icon name="plus" size={17} />
                  </button>
                  <AvatarMenu onLogout={logout} />
                </div>
              </>
            )}
          </header>
        )}

        {/* Content */}
        <div className="flex-1 overflow-hidden">
          {/* Chat View: 打开群聊时全屏 */}
          {view === "chat" && activeGroup ? (
            <div className="flex h-full min-w-0 flex-col min-h-0">
              <ChatView
                key={activeGroup.id}
                group={activeGroup}
                onOpenSettings={() => setShowSettings(true)}
                onAddMember={() => setShowInvite(true)}
                onBack={closeChat}
              />
              {showSettings && (
                <GroupSettingsPanel
                  group={activeGroup}
                  onClose={() => setShowSettings(false)}
                  onChanged={reloadGroup}
                />
              )}
              {showInvite && (
                <InviteModal
                  group={activeGroup}
                  open={showInvite}
                  onClose={() => setShowInvite(false)}
                  onInvited={() => {}}
                  canAddAgent={activeGroup.my_role === "owner" || activeGroup.my_role === "manager"}
                  canAddService={activeGroup.my_role === "owner" || activeGroup.my_role === "manager"}
                />
              )}
            </div>
          ) : view === "contacts" ? (
            /* 好友列表 */
            <div className="h-full">
              <ContactsPanel
                showAddFriend={showAddFriend}
                showCreateService={showCreateService}
                onCloseAddFriend={() => setShowAddFriend(false)}
                onCloseCreateService={() => setShowCreateService(false)}
              />
            </div>
          ) : (
            /* 会话列表（未打开具体群聊） */
            <div className="flex h-full flex-col">
              <Sidebar
                inbox={inbox}
                activeId={activeGroup?.id}
                onSelect={openGroup}
                onNewGroup={() => setShowNewGroup(true)}
              />
            </div>
          )}
        </div>

        {/* Bottom Tab Bar — 聊天详情页隐藏 */}
        {!(view === "chat" && activeGroup) && (
          <BottomTabBar
            tabs={bottomTabs}
            activeKey={view}
            onTabChange={(key) => {
              closeChat();
              setView(key as View);
            }}
          />
        )}

        <NewGroupModal
          open={showNewGroup}
          onClose={() => setShowNewGroup(false)}
          onCreated={(g) => {
            setShowNewGroup(false);
            refreshInbox();
            openGroup(g.id);
          }}
        />
      </div>
    );
  }

  // ========== Desktop Layout (unchanged) ==========
  return (
    <div className="flex h-full overflow-hidden">
      {/* Left rail */}
      <div className="flex w-16 flex-col items-center gap-2 border-r border-ink-100 bg-white py-4">
        <div className="mb-2">
          <Logo size={38} className="rounded-[12px]" />
        </div>
        <div className="mb-1 h-px w-8 bg-ink-100" />
        <IconButton
          active={view === "chat"}
          onClick={() => setView("chat")}
          label={t("nav.groups")}
          icon="chat"
        />
        <IconButton
          active={view === "contacts"}
          onClick={() => {
            setView("contacts");
          }}
          label={t("nav.contacts")}
          icon="contacts"
        />

        <div className="mt-auto flex flex-col items-center gap-2">
          <Link
            to="/docs"
            className="flex h-10 w-10 items-center justify-center rounded-[12px] text-ink-400 transition-all duration-fast ease-smooth hover:bg-ink-50 hover:text-ink-900"
            title={t("nav.docs")}
            aria-label={t("nav.docs")}
          >
            <Icon name="book" size={18} />
          </Link>
          <button
            onClick={() => setLang(lang === "zh" ? "en" : "zh")}
            className="flex h-10 w-10 items-center justify-center rounded-[12px] text-ink-400 transition-all duration-fast ease-smooth hover:bg-ink-50 hover:text-ink-900"
            title="Language"
          >
            <Icon name="globe" size={18} />
          </button>
          <button
            onClick={logout}
            className="flex h-10 w-10 items-center justify-center rounded-[12px] text-ink-400 transition-all duration-fast ease-smooth hover:bg-ink-50 hover:text-pop-red"
            title={t("auth.logout")}
          >
            <Icon name="logout" size={18} />
          </button>
        </div>
      </div>

      {/* Sidebar / contacts */}
      {view === "chat" ? (
        <Sidebar
          inbox={inbox}
          activeId={activeGroup?.id}
          onSelect={openGroup}
          onNewGroup={() => setShowNewGroup(true)}
        />
      ) : (
        <ContactsPanel />
      )}

      {/* Main area */}
      {view === "chat" && activeGroup ? (
        <div className="flex min-w-0 flex-1">
          <ChatView
            key={activeGroup.id}
            group={activeGroup}
            onOpenSettings={() => setShowSettings(true)}
            onAddMember={() => setShowInvite(true)}
          />
          {showSettings && (
            <GroupSettingsPanel
              group={activeGroup}
              onClose={() => setShowSettings(false)}
              onChanged={reloadGroup}
            />
          )}
          {showInvite && (
            <InviteModal
              group={activeGroup}
              open={showInvite}
              onClose={() => setShowInvite(false)}
              onInvited={() => {}}
              canAddAgent={activeGroup.my_role === "owner" || activeGroup.my_role === "manager"}
              canAddService={activeGroup.my_role === "owner" || activeGroup.my_role === "manager"}
            />
          )}
        </div>
      ) : view === "chat" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-ink-50 text-center">
          {loading ? (
            <Spinner />
          ) : (
            <>
              <div className="flex h-16 w-16 items-center justify-center rounded-bubble border border-ink-100 bg-white text-ink-400 shadow-card">
                <Icon name="chat" size={30} />
              </div>
              <p className="text-xl font-bold text-ink-900">{t("chat.placeholder")}</p>
              <p className="text-sm text-ink-500">← {t("nav.groups")}</p>
            </>
          )}
        </div>
      ) : null}

      <NewGroupModal
        open={showNewGroup}
        onClose={() => setShowNewGroup(false)}
        onCreated={(g) => {
          setShowNewGroup(false);
          refreshInbox();
          openGroup(g.id);
        }}
      />
    </div>
  );
}

function IconButton({
  active,
  onClick,
  label,
  icon,
}: {
  active?: boolean;
  onClick: () => void;
  label: string;
  icon: IconName;
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      className={`flex h-10 w-10 items-center justify-center rounded-[12px] transition-all duration-fast ease-smooth ${
        active
          ? "bg-[#FFD666] text-ink-900 shadow-[0_4px_12px_rgba(255,214,102,0.5)]"
          : "text-ink-400 hover:bg-ink-50 hover:text-ink-900"
      }`}
    >
      <Icon name={icon} size={19} />
    </button>
  );
}