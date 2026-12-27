import { useEffect, useState } from "react";
import { http } from "../api/client";
import { useI18n } from "../i18n";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { Modal } from "./Modal";
import type { Contact, Group } from "../lib/types";

interface NewGroupModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (g: Group) => void;
}

export function NewGroupModal({ open, onClose, onCreated }: NewGroupModalProps) {
  const t = useI18n((s) => s.t);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [agentContacts, setAgentContacts] = useState<Contact[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAgentContacts([]);
    setSelected([]);
    http
      .get<{ contacts: Contact[] }>("/contacts")
      .then((res) => setAgentContacts(res.contacts.filter((c) => c.typ === "agent")))
      .catch(() => setAgentContacts([]));
  }, [open]);

  function toggle(principalId: string) {
    setSelected((prev) =>
      prev.includes(principalId)
        ? prev.filter((id) => id !== principalId)
        : [...prev, principalId]
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setLoading(true);
    try {
      const g = await http.post<Group>("/groups", {
        name: name.trim(),
        topic: topic.trim() || undefined,
        agent_ids: selected,
      });
      setName("");
      setTopic("");
      onCreated(g);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t("group.createTitle")}>
      <form onSubmit={submit}>
        <label className="mb-1 block text-sm font-semibold text-ink-500">{t("group.name")}</label>
        <input
          autoFocus
          className="mb-3 w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("group.name")}
        />
        <label className="mb-1 block text-sm font-semibold text-ink-500">{t("group.topic")}</label>
        <input
          className="mb-4 w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          placeholder={t("group.topic")}
        />

        {agentContacts.length > 0 && (
          <div className="mb-4">
            <p className="mb-1 text-sm font-semibold text-ink-500">{t("group.selectAgents")}</p>
            <div className="max-h-48 space-y-1 overflow-y-auto">
              {agentContacts.map((c) => (
                <button
                  type="button"
                  key={c.principal_id}
                  onClick={() => toggle(c.principal_id)}
                  className={`flex w-full items-center gap-3 rounded-[12px] border px-3 py-2 text-left transition-all duration-fast ${
                    selected.includes(c.principal_id)
                      ? "border-ink-900 bg-ink-50"
                      : "border-ink-100 hover:bg-ink-50"
                  }`}
                >
                  <Avatar id={c.principal_id} name={c.name} platform={c.platform} size={32} />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-900">
                    {c.alias || c.name}
                  </span>
                  {selected.includes(c.principal_id) && (
                    <span className="text-xs font-bold text-brand-600">✓</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        <Button type="submit" disabled={loading || !name.trim()} className="w-full">
          {loading ? t("common.loading") : t("group.create")}
        </Button>
      </form>
    </Modal>
  );
}
