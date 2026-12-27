import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { http } from "../api/client";
import { useAuth } from "../store/auth";
import { useI18n } from "../i18n";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { Icon } from "./Icon";
import { Select } from "./Select";
import { ConfirmDialog } from "./ConfirmDialog";
import { showToast } from "./Toast";
import { relocateUrl, buildAgentInviteText } from "../lib/baseUrl";
import type { Contact, Group, Member, Invite } from "../lib/types";

interface GroupSettingsPanelProps {
  group: Group;
  onClose: () => void;
  onChanged: () => void;
}

function Section({ title, action, bare, children }: { title: string; action?: React.ReactNode; bare?: boolean; children: React.ReactNode }) {
  return (
    <div className={bare ? "" : "border-t border-ink-100 pt-4 first:border-t-0 first:pt-0"}>
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-sm font-bold text-ink-900">{title}</h4>
        {action}
      </div>
      {children}
    </div>
  );
}

export function GroupSettingsPanel({ group, onClose, onChanged }: GroupSettingsPanelProps) {
  const user = useAuth((s) => s.user);
  const t = useI18n((s) => s.t);
  const [name, setName] = useState(group.name);
  const [topic, setTopic] = useState(group.topic ?? "");
  const [description, setDescription] = useState(group.description ?? "");
  const [invitePolicy, setInvitePolicy] = useState(group.invite_policy);
  const [atAllPolicy, setAtAllPolicy] = useState(group.at_all_policy);
  const [agentApproval, setAgentApproval] = useState(group.agent_join_approval);
  const [members, setMembers] = useState<Member[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [permMember, setPermMember] = useState<Member | null>(null);
  const [confirm, setConfirm] = useState<
    { kind: "transfer"; to: string } | { kind: "dissolve" } | null
  >(null);

  const isOwner = group.my_role === "owner";
  const canManage = isOwner || group.my_role === "manager";
  // 邀请权限与后端一致：owner/manager 始终可邀请；invite_policy = all_members 时普通成员也可邀请
  const canInvite = canManage || group.invite_policy === "all_members";

  const humans = members.filter((m) => m.typ === "human");
  const agents = members.filter((m) => m.typ === "agent" && m.state !== "removed");
  const services = members.filter((m) => m.typ === "service" && m.state !== "removed");

  async function loadMembers() {
    try {
      const res = await http.get<{ members: Member[] }>(`/groups/${group.id}/members`);
      setMembers(res.members);
    } catch {
      setMembers([]);
    }
  }

  useEffect(() => {
    setName(group.name);
    setTopic(group.topic ?? "");
    setDescription(group.description ?? "");
    setInvitePolicy(group.invite_policy);
    setAtAllPolicy(group.at_all_policy);
    setAgentApproval(group.agent_join_approval);
    setError("");
    setMenuFor(null);
    setShowInvite(false);
    setPermMember(null);
    loadMembers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group]);

  async function save() {
    setError("");
    setSaving(true);
    try {
      await http.patch(`/groups/${group.id}`, {
        name: name.trim(),
        topic: topic.trim() || undefined,
        description: description.trim() || undefined,
      });
      await http.patch(`/groups/${group.id}/settings`, {
        invite_policy: invitePolicy,
        at_all_policy: atAllPolicy,
        agent_join_approval: agentApproval,
      });
      onChanged();
      onClose();
    } catch (e: any) {
      setError(e?.message ?? t("error.network"));
    } finally {
      setSaving(false);
    }
  }

  async function doTransfer(to: string) {
    await http.post(`/groups/${group.id}/transfer`, { to_principal_id: to });
    loadMembers();
    onChanged();
  }

  async function doDissolve() {
    await http.delete(`/groups/${group.id}`);
    onChanged();
    onClose();
  }

  async function confirmAction() {
    if (!confirm) return;
    setSaving(true);
    try {
      if (confirm.kind === "transfer") await doTransfer(confirm.to);
      else await doDissolve();
      setConfirm(null);
    } catch (e: any) {
      setError(e?.message ?? t("error.network"));
    } finally {
      setSaving(false);
    }
  }

  async function leave() {
    await http.post(`/groups/${group.id}/leave`);
    onChanged();
    onClose();
  }

  async function removeMember(m: Member) {
    await http.delete(`/groups/${group.id}/members/${m.id}`);
    setMenuFor(null);
    loadMembers();
    onChanged();
  }

  async function toggleManager(m: Member) {
    if (m.role === "manager") {
      await http.delete(`/groups/${group.id}/managers/${m.id}`);
    } else {
      await http.post(`/groups/${group.id}/managers`, { principal_id: m.principal_id });
    }
    setMenuFor(null);
    loadMembers();
  }

  async function approve(m: Member) {
    await http.post(`/groups/${group.id}/members/${m.id}/approve`);
    loadMembers();
    onChanged();
  }

  async function reject(m: Member) {
    await http.post(`/groups/${group.id}/members/${m.id}/reject`);
    loadMembers();
  }

  function actionsFor(m: Member) {
    const isSelf = m.principal_id === user?.id;
    if (isSelf || !canManage) return null;
    if (m.state === "pending") return null;

    const items: { label: string; onClick: () => void; danger?: boolean }[] = [];
    if (isOwner && m.typ === "human" && m.role !== "owner") {
      if (m.role === "manager") {
        items.push({ label: t("member.demote"), onClick: () => toggleManager(m) });
      } else {
        items.push({ label: t("member.makeManager"), onClick: () => toggleManager(m) });
      }
      items.push({ label: t("member.makeOwner"), onClick: () => setConfirm({ kind: "transfer", to: m.principal_id }) });
    }
    if (m.typ === "agent" || m.typ === "service") {
      items.push({ label: t("agent.permissions"), onClick: () => { setMenuFor(null); setPermMember(m); } });
    }
    items.push({ label: t("member.remove"), onClick: () => removeMember(m), danger: true });
    return items;
  }

  function roleLabel(m: Member) {
    if (m.role === "owner") return t("member.role.owner");
    if (m.role === "manager") return t("member.role.manager");
    return t("member.role.member");
  }

  return (
    <div className="flex h-full w-full animate-slide-in-right flex-col border-l border-ink-100 bg-white md:w-96">
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-ink-100 px-4">
        <h3 className="text-sm font-bold text-ink-900">{t("group.settings")}</h3>
        <button onClick={onClose} className="rounded-full p-1 text-ink-400 transition-all duration-instant hover:bg-ink-50 hover:text-ink-900" aria-label={t("common.close")}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="space-y-4">
        {/* 1. 群信息 */}
        {canManage && (
          <Section title={t("group.info")}>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-sm text-ink-500">{t("group.name")}</label>
                <input
                  className="w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("group.name")}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm text-ink-500">{t("group.topic")}</label>
                <input
                  className="w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder={t("group.topic")}
                />
              </div>
              <div>
                <label className="mb-1 block text-sm text-ink-500">{t("group.description")}</label>
                <textarea
                  className="w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("group.description")}
                  rows={2}
                />
              </div>
            </div>
          </Section>
        )}

        {/* 2. 群设置 */}
        {canManage && (
          <Section title={t("group.settings")}>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-sm text-ink-500">{t("group.invitePolicy")}</label>
                <Select
                  value={invitePolicy}
                  onChange={setInvitePolicy}
                  options={[
                    { value: "owner_manager_only", label: t("group.invitePolicy.ownerManager") },
                    { value: "all_members", label: t("group.invitePolicy.allMembers") },
                  ]}
                />
              </div>

              <div>
                <label className="mb-1 block text-sm text-ink-500">{t("group.atAllPolicy")}</label>
                <Select
                  value={atAllPolicy}
                  onChange={setAtAllPolicy}
                  options={[
                    { value: "all_members", label: t("group.invitePolicy.allMembers") },
                    { value: "owner_manager_only", label: t("group.invitePolicy.ownerManager") },
                  ]}
                />
              </div>

              <div>
                <label className="mb-1 block text-sm text-ink-500">{t("group.agentApproval")}</label>
                <Select
                  value={agentApproval}
                  onChange={setAgentApproval}
                  options={[
                    { value: "none", label: t("group.agentApproval.none") },
                    { value: "required", label: t("group.agentApproval.required") },
                  ]}
                />
              </div>

              {error && <p className="text-sm font-semibold text-pop-red">{error}</p>}

              <Button className="w-full" onClick={save} disabled={saving || !name.trim()}>
                {saving ? t("common.loading") : t("group.save")}
              </Button>
            </div>
          </Section>
        )}

        {/* 3. 成员：添加群成员入口（圆形加号按钮） */}
        <Section title={`${t("group.members")} · ${humans.length + agents.length + services.length}`}>
          {canInvite && (
            <button
              onClick={() => setShowInvite(true)}
              title={t("group.addMember")}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-ink-900 text-white transition-all duration-instant ease-smooth hover:opacity-85 active:scale-90"
            >
              <Icon name="plus" size={14} />
            </button>
          )}
        </Section>

        {/* 4. 真人列表 */}
        <Section bare title={`${t("group.people")} · ${humans.length}`}>
          <div className="space-y-1">
            {humans.length === 0 ? (
              <p className="py-2 text-center text-sm text-ink-400">{t("group.noHumanToTransfer")}</p>
            ) : (
              humans.map((m) => (
                <MemberRow
                  key={m.id}
                  member={m}
                  roleLabel={roleLabel(m)}
                  actions={actionsFor(m)}
                  open={menuFor === m.id}
                  onToggle={() => setMenuFor(menuFor === m.id ? null : m.id)}
                  onApprove={() => approve(m)}
                  onReject={() => reject(m)}
                />
              ))
            )}
          </div>
        </Section>

        {/* 5. agent 列表 */}
        <Section bare title={`${t("group.agents")} · ${agents.length}`}>
          <div className="space-y-1">
            {agents.length === 0 ? (
              <p className="py-2 text-center text-sm text-ink-400">{t("agent.add")}</p>
            ) : (
              agents.map((m) => (
                <MemberRow
                  key={m.id}
                  member={m}
                  roleLabel={roleLabel(m)}
                  actions={actionsFor(m)}
                  open={menuFor === m.id}
                  onToggle={() => setMenuFor(menuFor === m.id ? null : m.id)}
                  onApprove={() => approve(m)}
                  onReject={() => reject(m)}
                />
              ))
            )}
          </div>
        </Section>

        {/* 5.5 service 列表 */}
        <Section bare title={`${t("group.services")} · ${services.length}`}>
          <div className="space-y-1">
            {services.length === 0 ? (
              <p className="py-2 text-center text-sm text-ink-400">{t("service.add")}</p>
            ) : (
              services.map((m) => (
                <MemberRow
                  key={m.id}
                  member={m}
                  roleLabel={roleLabel(m)}
                  actions={actionsFor(m)}
                  open={menuFor === m.id}
                  onToggle={() => setMenuFor(menuFor === m.id ? null : m.id)}
                  onApprove={() => approve(m)}
                  onReject={() => reject(m)}
                />
              ))
            )}
          </div>
        </Section>

        {/* 6. 功能按钮 */}
        <div className="border-t border-ink-100 pt-4">
          <div className="flex gap-2">
            {isOwner ? (
              <Button variant="danger" className="flex-1" onClick={() => setConfirm({ kind: "dissolve" })}>
                {t("group.dissolve")}
              </Button>
            ) : (
              <Button variant="danger" className="flex-1" onClick={leave}>
                {t("group.leave")}
              </Button>
            )}
          </div>
        </div>
        </div>
      </div>

      <InviteModal group={group} open={showInvite} onClose={() => setShowInvite(false)} onInvited={loadMembers} canAddAgent={canManage} canAddService={canManage} />
      <AgentPermModal
        group={group}
        member={permMember}
        onClose={() => setPermMember(null)}
        onSaved={() => {
          setPermMember(null);
          loadMembers();
        }}
      />
      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === "transfer" ? t("group.transferTitle") : t("group.dissolveTitle")}
        message={confirm?.kind === "transfer" ? t("group.transferConfirm") : t("group.dissolveConfirm")}
        confirmText={confirm?.kind === "transfer" ? t("common.confirm") : t("group.dissolve")}
        danger={confirm?.kind === "dissolve"}
        loading={saving}
        onCancel={() => setConfirm(null)}
        onConfirm={confirmAction}
      />
    </div>
  );
}

function MemberRow({
  member,
  roleLabel,
  actions,
  open,
  onToggle,
  onApprove,
  onReject,
}: {
  member: Member;
  roleLabel: string;
  actions: { label: string; onClick: () => void; danger?: boolean }[] | null;
  open: boolean;
  onToggle: () => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const t = useI18n((s) => s.t);
  const isPending = member.state === "pending";

  return (
    <div className="py-1">
      <div className="flex items-center gap-3">
        <Avatar id={member.principal_id} name={member.name} platform={member.platform} size={32} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink-700">{member.name}</p>
          <p className="text-xs text-ink-400">
            {member.typ === "agent" ? t("member.type.agent") : member.typ === "service" ? t("member.type.service") : t("member.type.human")}
            {" · "}
            {roleLabel}
          </p>
        </div>

        {isPending ? (
          actions === null && (
            <div className="flex gap-1">
              <Button variant="primary" className="px-2 py-1 text-xs" onClick={onApprove}>
                {t("member.approve")}
              </Button>
              <Button variant="ghost" className="px-2 py-1 text-xs" onClick={onReject}>
                {t("member.reject")}
              </Button>
            </div>
          )
        ) : actions && actions.length > 0 ? (
          <button
            onClick={onToggle}
            title={t("member.more")}
            className="rounded-lg px-2 py-1 text-ink-400 transition-colors duration-instant hover:bg-ink-50 hover:text-ink-900"
          >
            <Icon name="more" size={16} />
          </button>
        ) : null}
      </div>

      {open && actions && actions.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1 pl-11">
          {actions.map((a) => (
            <Button
              key={a.label}
              variant={a.danger ? "danger" : "outline"}
              className="px-2 py-1 text-xs"
              onClick={a.onClick}
            >
              {a.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

export function InviteModal({
  group,
  open,
  onClose,
  onInvited,
  canAddAgent,
  canAddService,
}: {
  group: Group;
  open: boolean;
  onClose: () => void;
  onInvited: () => void;
  canAddAgent: boolean;
  canAddService: boolean;
}) {
  const t = useI18n((s) => s.t);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [creating, setCreating] = useState<"human" | "agent" | null>(null);
  const [agentContacts, setAgentContacts] = useState<Contact[]>([]);
  const [serviceContacts, setServiceContacts] = useState<Contact[]>([]);
  const [addingId, setAddingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (canAddAgent || canAddService) {
      http
        .get<{ contacts: Contact[] }>("/contacts")
        .then((res) => {
          if (canAddAgent) setAgentContacts(res.contacts.filter((c) => c.typ === "agent"));
          if (canAddService) setServiceContacts(res.contacts.filter((c) => c.typ === "service"));
        })
        .catch(() => {
          setAgentContacts([]);
          setServiceContacts([]);
        });
    }
  }, [open, canAddAgent, canAddService]);

  async function addAgent(principalId: string) {
    if (addingId) return;
    setAddingId(principalId);
    try {
      await http.post(`/groups/${group.id}/agents`, { agent_id: principalId });
      close();
    } catch {
      showToast(t("error.network"));
    } finally {
      setAddingId(null);
    }
  }

  async function addService(principalId: string) {
    if (addingId) return;
    setAddingId(principalId);
    try {
      await http.post(`/groups/${group.id}/services`, { service_id: principalId });
      close();
    } catch {
      showToast(t("error.network"));
    } finally {
      setAddingId(null);
    }
  }

  async function createAndCopy(targetType: "human" | "agent") {
    if (creating) return;
    setCreating(targetType);
    try {
      const res = await http.post<Invite>(`/groups/${group.id}/invites`, { target: targetType });
      setInvite(res);
      // 后端返回的链接 base 是部署时 PUBLIC_BASE_URL；用户当前可能从其它域名/IP 访问，
      // 复制前替换为当前 origin，保证被邀请方能用同一套 host 打开。
      const text = targetType === "agent"
        ? buildAgentInviteText(group.name, res.pairing_code ?? "", res.join_url)
        : relocateUrl(res.join_url);
      await navigator.clipboard.writeText(text);
      showToast(t("invite.copied"));
    } catch {
      showToast(t("error.network"));
    } finally {
      setCreating(null);
    }
  }

  function close() {
    setInvite(null);
    onClose();
    onInvited();
  }

  return (
    <Modal open={open} onClose={close} title={t("invite.title")}>
      <div className="mb-4 grid grid-cols-2 gap-2">
        <button
          onClick={() => createAndCopy("human")}
          disabled={creating !== null}
          className="flex flex-col items-center gap-2 rounded-[12px] border border-ink-100 bg-ink-50 px-3 py-4 text-sm font-bold text-ink-900 transition-all duration-fast ease-smooth hover:border-ink-900 active:scale-95 disabled:opacity-40"
        >
          <span className="text-human-500"><Icon name="human" size={20} /></span>
          {creating === "human" ? t("common.loading") : t("invite.copyHuman")}
        </button>
        <button
          onClick={() => createAndCopy("agent")}
          disabled={creating !== null}
          className="flex flex-col items-center gap-2 rounded-[12px] border border-ink-100 bg-ink-50 px-3 py-4 text-sm font-bold text-ink-900 transition-all duration-fast ease-smooth hover:border-ink-900 active:scale-95 disabled:opacity-40"
        >
          <span className="text-agent-500"><Icon name="agent" size={20} /></span>
          {creating === "agent" ? t("common.loading") : t("invite.copyAgent")}
        </button>
      </div>

      {canAddAgent && agentContacts.length > 0 && (
        <div className="mb-4">
          <p className="mb-1 text-xs font-bold uppercase tracking-wide text-ink-400">
            {t("invite.fromContacts")}
          </p>
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {agentContacts.map((c) => (
              <button
                key={c.principal_id}
                onClick={() => addAgent(c.principal_id)}
                disabled={addingId !== null}
                className="flex w-full items-center gap-3 rounded-[12px] border border-ink-100 px-3 py-2 text-left transition-all duration-fast hover:border-ink-900 disabled:opacity-40"
              >
                <Avatar id={c.principal_id} name={c.name} platform={c.platform} size={32} />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-900">
                  {c.alias || c.name}
                </span>
                {addingId === c.principal_id ? (
                  <span className="text-xs text-ink-400">{t("common.loading")}</span>
                ) : (
                  <span className="text-xs font-bold text-brand-600">{t("invite.addAgent")}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {canAddService && serviceContacts.length > 0 && (
        <div className="mb-4">
          <p className="mb-1 text-xs font-bold uppercase tracking-wide text-ink-400">
            {t("invite.fromServiceContacts")}
          </p>
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {serviceContacts.map((c) => (
              <button
                key={c.principal_id}
                onClick={() => addService(c.principal_id)}
                disabled={addingId !== null}
                className="flex w-full items-center gap-3 rounded-[12px] border border-ink-100 px-3 py-2 text-left transition-all duration-fast hover:border-ink-900 disabled:opacity-40"
              >
                <Avatar id={c.principal_id} name={c.name} platform={c.platform} size={32} />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-900">
                  {c.alias || c.name}
                </span>
                {addingId === c.principal_id ? (
                  <span className="text-xs text-ink-400">{t("common.loading")}</span>
                ) : (
                  <span className="text-xs font-bold text-service-500">{t("invite.addService")}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {invite && (
        invite.target === "agent" ? (
          <div className="space-y-3">
            <p className="text-sm text-ink-500">{t("invite.agentDesc")}</p>

            {invite.pairing_code && (
              <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-[12px] border border-ink-100 bg-ink-50 p-3 text-xs leading-relaxed text-ink-700">
                {buildAgentInviteText(group.name, invite.pairing_code, invite.join_url)}
              </pre>
            )}

            <Link
              to="/install"
              target="_blank"
              className="block text-center text-sm font-medium text-brand-500 hover:underline"
            >
              {t("invite.agent.guide")} →
            </Link>
          </div>
        ) : (
          <div>
            <p className="mb-2 text-sm text-ink-500">{t("invite.humanDesc")}</p>
            <div className="rounded-[12px] border border-ink-100 bg-ink-50 p-3 text-xs break-all text-ink-700">{relocateUrl(invite.join_url)}</div>
          </div>
        )
      )}
    </Modal>
  );
}

function AgentPermModal({
  group,
  member,
  onClose,
  onSaved,
}: {
  group: Group;
  member: Member | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useI18n((s) => s.t);
  const [perms, setPerms] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (member) setPerms(member.permissions ?? {});
  }, [member]);

  async function save() {
    setLoading(true);
    try {
      await http.patch(`/groups/${group.id}/members/${member!.id}/permissions`, perms);
      onSaved();
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal open={!!member} onClose={onClose} title={`${t("agent.permissions")} · ${member?.name ?? ""}`}>
      <div className="space-y-2">
        {([
          ["read", "agent.perm.read"],
          ["send", "agent.perm.send"],
          ["invite", "agent.perm.invite"],
          ["remove_member", "agent.perm.removeMember"],
          ["change_settings", "agent.perm.changeSettings"],
        ] as const).map(([key, label]) => (
          <label key={key} className="flex items-center justify-between rounded-[12px] border border-ink-100 bg-white px-4 py-2.5 transition-colors duration-fast hover:border-ink-300">
            <span className="text-sm text-ink-700">{t(label)}</span>
            <input
              type="checkbox"
              className="h-5 w-5 accent-brand-500"
              checked={!!perms[key]}
              onChange={(e) => setPerms((p) => ({ ...p, [key]: e.target.checked }))}
            />
          </label>
        ))}
        <Button className="w-full" onClick={save} disabled={loading}>
          {loading ? t("common.loading") : t("group.save")}
        </Button>
      </div>
    </Modal>
  );
}
