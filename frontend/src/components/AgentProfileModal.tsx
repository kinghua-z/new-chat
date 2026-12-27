import { useEffect, useState } from "react";
import { http } from "../api/client";
import { useI18n } from "../i18n";
import { Modal } from "./Modal";
import { Button } from "./Button";
import type { AgentProfile } from "../lib/types";

/**
 * 主人编辑其 agent 的 profile（name + persona）。
 * name 空则不允许保存；persona 留空表示清除角色设定。
 */
export function AgentProfileModal({
  agentId,
  agentName,
  onClose,
  onSaved,
}: {
  agentId: string;
  agentName: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useI18n((s) => s.t);
  const [name, setName] = useState(agentName);
  const [persona, setPersona] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setError("");
    setLoading(true);
    http
      .get<AgentProfile>(`/agents/${agentId}/profile`)
      .then((p) => {
        if (cancelled) return;
        setName(p.name);
        setPersona(p.persona ?? "");
      })
      .catch((e: any) => {
        if (cancelled) return;
        setError(e?.status === 403 ? t("agent.profile.notOwner") : t("error.network"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  async function save() {
    if (!name.trim()) return;
    setSaving(true);
    setError("");
    try {
      await http.put(`/agents/${agentId}/profile`, {
        name: name.trim(),
        persona, // 空串 = 清除角色设定
      });
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e?.status === 403 ? t("agent.profile.notOwner") : e?.message ?? t("error.network"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`${t("agent.profile")} · ${agentName}`}>
      {loading ? (
        <p className="py-6 text-center text-sm text-ink-400">{t("common.loading")}</p>
      ) : (
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-sm text-ink-500">{t("agent.name")}</label>
            <input
              className="w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("agent.name")}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm text-ink-500">{t("agent.profile.persona")}</label>
            <textarea
              className="w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
              placeholder={t("agent.profile.personaPlaceholder")}
              rows={5}
            />
            <p className="mt-1 text-xs text-ink-400">{t("agent.profile.personaHint")}</p>
          </div>

          {error && <p className="text-sm font-semibold text-pop-red">{error}</p>}

          <Button className="w-full" onClick={save} disabled={saving || !name.trim()}>
            {saving ? t("common.loading") : t("group.save")}
          </Button>
        </div>
      )}
    </Modal>
  );
}
