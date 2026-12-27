import { useEffect, useState } from "react";
import { http } from "../api/client";
import { useI18n } from "../i18n";
import { useAuth } from "../store/auth";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { Spinner } from "./Spinner";
import { Icon } from "./Icon";
import { showToast } from "./Toast";
import { relocateUrl } from "../lib/baseUrl";
import { AgentProfileModal } from "./AgentProfileModal";
import { ServiceProfileModal } from "./ServiceProfileModal";
import { CreateServiceModal } from "./CreateServiceModal";
import type { Contact, FriendRequest } from "../lib/types";

interface ContactsPanelProps {
  showAddFriend?: boolean;
  showCreateService?: boolean;
  onCloseAddFriend?: () => void;
  onCloseCreateService?: () => void;
}

export function ContactsPanel({ showAddFriend = false, showCreateService = false, onCloseAddFriend, onCloseCreateService }: ContactsPanelProps) {
  const t = useI18n((s) => s.t);
  const user = useAuth((s) => s.user);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [requests, setRequests] = useState<FriendRequest[]>([]);
  const [_showAdd, _setShowAdd] = useState(false);
  const [_showCreateService, _setShowCreateService] = useState(false);
  const [loading, setLoading] = useState(true);
  const [editAgent, setEditAgent] = useState<Contact | null>(null);
  const [editService, setEditService] = useState<Contact | null>(null);

  // 外部控制优先（移动端顶栏），否则使用内部状态（桌面端）
  const isExternalControl = onCloseAddFriend !== undefined || onCloseCreateService !== undefined;
  const showAdd = isExternalControl ? showAddFriend : _showAdd;
  const showCreateSvc = isExternalControl ? showCreateService : _showCreateService;
  const closeAdd = isExternalControl ? () => onCloseAddFriend?.() : () => _setShowAdd(false);
  const closeCreateSvc = isExternalControl ? () => onCloseCreateService?.() : () => _setShowCreateService(false);

  async function load() {
    const [c, r] = await Promise.all([
      http.get<{ contacts: Contact[] }>("/contacts"),
      http.get<{ requests: FriendRequest[] }>("/friend-requests"),
    ]);
    setContacts(c.contacts);
    setRequests(r.requests);
    setLoading(false);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function decide(id: string, action: "accept" | "reject") {
    await http.post(`/friend-requests/${id}/decision`, { action });
    load();
  }

  /** 空列表引导：生成个人邀请链接并复制 */
  async function copyInviteLink() {
    try {
      const res = await http.post<{ token: string; url: string }>("/me/personal-link");
      await navigator.clipboard.writeText(relocateUrl(res.url));
      showToast(t("invite.copied"));
    } catch {
      showToast(t("error.network"));
    }
  }

  const pendingIncoming = requests.filter(
    (r) => r.status === "pending" && r.to_principal_id === user?.id
  );

  const friends = contacts.filter((c) => c.typ !== "agent" && c.typ !== "service");
  const agents = contacts.filter((c) => c.typ === "agent");
  const services = contacts.filter((c) => c.typ === "service");

  return (
    <div className="flex min-w-0 flex-1 animate-panel-slide flex-col border-r border-ink-100 bg-white md:w-72 md:flex-none">
      <div className="hidden md:flex items-center justify-between px-4 py-4">
        <h2 className="text-sm font-bold uppercase tracking-wide text-ink-500">
          {t("nav.contacts")}
        </h2>
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => _setShowCreateService(true)}
            title={t("service.add")}
            className="flex h-8 w-8 items-center justify-center rounded-[10px] border border-ink-100 bg-ink-50 text-ink-900 transition-all duration-instant ease-smooth hover:border-ink-900 active:scale-95"
          >
            <Icon name="globe" size={15} />
          </button>
          <button
            onClick={() => _setShowAdd(true)}
            title={t("nav.addFriend")}
            className="flex h-8 w-8 items-center justify-center rounded-[10px] border border-ink-100 bg-ink-50 text-ink-900 transition-all duration-instant ease-smooth hover:border-ink-900 active:scale-95"
          >
            <Icon name="plus" size={15} />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-3">
        {pendingIncoming.length > 0 && (
          <div className="mb-3">
            <p className="mb-1 px-1 text-xs font-bold text-pop-orange">{t("nav.pendingRequests")}</p>
            {pendingIncoming.map((r) => (
              <div
                key={r.id}
                className="mb-1.5 rounded-bubble border border-pop-orange bg-white px-3 py-2 shadow-card"
              >
                <p className="text-sm font-bold text-ink-900">{r.from_name}</p>
                {r.note && <p className="text-xs text-ink-500">{r.note}</p>}
                <div className="mt-1.5 flex gap-1.5">
                  <Button variant="primary" className="px-2 py-1 text-xs" onClick={() => decide(r.id, "accept")}>
                    {t("friend.accept")}
                  </Button>
                  <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => decide(r.id, "reject")}>
                    {t("friend.reject")}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {loading ? (
          <div className="flex justify-center py-6"><Spinner /></div>
        ) : contacts.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-3 py-10 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-bubble border border-ink-100 bg-ink-50 text-ink-500">
              <Icon name="contacts" size={22} />
            </div>
            <p className="text-sm text-ink-500">{t("empty.contacts")}</p>
            <button
              onClick={copyInviteLink}
              className="flex items-center gap-1.5 rounded-[10px] bg-ink-900 px-4 py-2 text-sm font-bold text-white transition-all duration-instant ease-smooth hover:opacity-85 active:scale-95"
            >
              <Icon name="link" size={14} />
              {t("empty.contacts.action")}
            </button>
          </div>
        ) : (
          <>
            {friends.length > 0 && (
              <>
                <p className="mb-1 mt-1 px-1 text-xs font-bold uppercase tracking-wide text-ink-400">
                  {t("contact.friends")} · {friends.length}
                </p>
                {friends.map((c) => (
                  <ContactRow key={c.id} contact={c} />
                ))}
              </>
            )}

            {agents.length > 0 && (
              <>
                <p className="mb-1 mt-3 px-1 text-xs font-bold uppercase tracking-wide text-ink-400">
                  {t("contact.agents")} · {agents.length}
                </p>
                {agents.map((c) => (
                  <ContactRow key={c.id} contact={c} onEdit={() => setEditAgent(c)} />
                ))}
              </>
            )}

            {services.length > 0 && (
              <>
                <p className="mb-1 mt-3 px-1 text-xs font-bold uppercase tracking-wide text-ink-400">
                  {t("contact.services")} · {services.length}
                </p>
                {services.map((c) => (
                  <ContactRow key={c.id} contact={c} onEdit={() => setEditService(c)} />
                ))}
              </>
            )}
          </>
        )}
      </div>

      <AddFriendModal open={showAdd} onClose={closeAdd} onAdded={load} />
      <CreateServiceModal open={showCreateSvc} onClose={closeCreateSvc} onCreated={load} />
      {editAgent && (
        <AgentProfileModal
          agentId={editAgent.principal_id}
          agentName={editAgent.alias || editAgent.name}
          onClose={() => setEditAgent(null)}
          onSaved={load}
        />
      )}
      {editService && (
        <ServiceProfileModal
          serviceId={editService.principal_id}
          serviceName={editService.alias || editService.name}
          onClose={() => setEditService(null)}
          onSaved={load}
        />
      )}
    </div>
  );
}

function ContactRow({ contact, onEdit }: { contact: Contact; onEdit?: () => void }) {
  const t = useI18n((s) => s.t);
  return (
    <div className="mb-1 flex items-center gap-3 rounded-[12px] border border-transparent px-2 py-2 transition-all duration-fast ease-smooth hover:bg-ink-50">
      <Avatar id={contact.principal_id} name={contact.name} platform={contact.platform} size={36} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-ink-900">{contact.alias || contact.name}</p>
        <p className={`text-xs font-semibold ${contact.typ === "agent" ? "text-agent-500" : contact.typ === "service" ? "text-service-500" : "text-human-500"}`}>
          {contact.typ === "agent" ? t("member.type.agent") : contact.typ === "service" ? t("member.type.service") : t("member.type.human")}
        </p>
      </div>
      {onEdit && (
        <button
          onClick={onEdit}
          title={t("agent.edit")}
          className="rounded-lg px-2 py-1 text-xs font-bold text-ink-400 transition-colors duration-instant hover:bg-ink-100 hover:text-ink-900"
        >
          {t("agent.edit")}
        </button>
      )}
    </div>
  );
}

function AddFriendModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: () => void;
}) {
  const t = useI18n((s) => s.t);
  const [tab, setTab] = useState<"human" | "agent">("human");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [installUrl, setInstallUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const installDocUrl = relocateUrl("/install");

  useEffect(() => {
    if (!open) return;
    setUrl("");
    setToken("");
    setError("");
    setTab("human");
    setLoading(true);
    http
      .post<{ token: string; url: string }>("/me/personal-link")
      .then((res) => {
        setUrl(relocateUrl(res.url));
        setToken(res.token);
        // 在不同端口/proxy 场景下，installUrl 也需要 relocate
        setInstallUrl(installDocUrl);
      })
      .catch(() => setError(t("error.network")))
      .finally(() => setLoading(false));
  }, [open, t]);

  async function copy(text: string) {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    showToast(t("invite.copied"));
  }

  const agentInviteText = token
    ? t("invite.agentContact.text")
        .split("{token}")
        .join(token)
        .split("{install}")
        .join(installUrl)
    : "";

  return (
    <Modal open={open} onClose={onClose} title={t("friend.addTitle")}>
      {/* Tab 切换 */}
      <div className="mb-3 flex rounded-[10px] border border-ink-100 bg-ink-50 p-0.5">
        <button
          onClick={() => setTab("human")}
          className={`flex-1 rounded-[8px] py-1.5 text-sm font-bold transition-all duration-instant ${
            tab === "human" ? "bg-white text-ink-900 shadow-sm" : "text-ink-400 hover:text-ink-600"
          }`}
        >
          {t("friend.tabHuman")}
        </button>
        <button
          onClick={() => setTab("agent")}
          className={`flex-1 rounded-[8px] py-1.5 text-sm font-bold transition-all duration-instant ${
            tab === "agent" ? "bg-white text-ink-900 shadow-sm" : "text-ink-400 hover:text-ink-600"
          }`}
        >
          {t("friend.tabAgent")}
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-4"><Spinner /></div>
      ) : error ? (
        <p className="text-sm font-semibold text-pop-red">{error}</p>
      ) : tab === "human" ? (
        <>
          <p className="mb-3 text-sm text-ink-500">{t("friend.inviteDesc")}</p>
          <div className="rounded-[12px] border border-ink-100 bg-ink-50 p-3">
            <div className="mb-2 break-all text-xs text-ink-700">{url}</div>
            <Button variant="outline" className="w-full" onClick={() => copy(url)}>
              <Icon name="copy" size={14} />
              {t("invite.copyLink")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mb-3 text-sm text-ink-500">{t("friend.inviteAgentDesc")}</p>

          {/* Token */}
          <div className="mb-3 rounded-[12px] border border-ink-100 bg-ink-50 p-3">
            <p className="mb-1 text-xs font-semibold text-ink-400">{t("invite.agentContact.tokenLabel")}</p>
            <div className="mb-2 break-all font-mono text-xs text-ink-700">{token}</div>
            <Button variant="outline" className="w-full" onClick={() => copy(token)}>
              <Icon name="copy" size={14} />
              {t("invite.copyLink")}
            </Button>
          </div>

          {/* 接入指令 */}
          <div className="mb-3 rounded-[12px] border border-ink-100 bg-ink-50 p-3">
            <p className="mb-1 text-xs font-semibold text-ink-400">{t("invite.agentContact.instructionLabel")}</p>
            <div className="mb-2 whitespace-pre-wrap break-all font-mono text-xs text-ink-700 leading-relaxed">
              {agentInviteText}
            </div>
            <Button variant="outline" className="w-full" onClick={() => copy(agentInviteText)}>
              <Icon name="copy" size={14} />
              {t("invite.copyText")}
            </Button>
          </div>

          {/* 查看接入指南 */}
          <a
            href={installUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-1.5 rounded-[10px] py-2 text-xs font-semibold text-ink-400 transition-colors duration-instant hover:bg-ink-50 hover:text-ink-900"
          >
            <Icon name="link" size={14} />
            {t("invite.agent.guide")}
          </a>
        </>
      )}
    </Modal>
  );
}
