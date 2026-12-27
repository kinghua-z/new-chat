import { useEffect, useState } from "react";
import { http } from "../api/client";
import { useI18n } from "../i18n";
import { Modal } from "./Modal";
import { Button } from "./Button";
import type { ServiceProfile } from "../lib/types";

/**
 * 主人编辑其 service 的 profile（name + description）。
 * name 空则不允许保存；description 留空表示清除说明。
 */
export function ServiceProfileModal({
  serviceId,
  serviceName,
  onClose,
  onSaved,
}: {
  serviceId: string;
  serviceName: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useI18n((s) => s.t);
  const [name, setName] = useState(serviceName);
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setError("");
    setLoading(true);
    http
      .get<ServiceProfile>(`/services/${serviceId}/profile`)
      .then((p) => {
        if (cancelled) return;
        setName(p.name);
        setDescription(p.description ?? "");
      })
      .catch((e: any) => {
        if (cancelled) return;
        setError(e?.status === 403 ? t("service.profile.notOwner") : t("error.network"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId]);

  async function save() {
    if (!name.trim()) return;
    setSaving(true);
    setError("");
    try {
      await http.put(`/services/${serviceId}/profile`, {
        name: name.trim(),
        description, // 空串 = 清除说明
      });
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e?.status === 403 ? t("service.profile.notOwner") : e?.message ?? t("error.network"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`${t("service.profile")} · ${serviceName}`}>
      {loading ? (
        <p className="py-6 text-center text-sm text-ink-400">{t("common.loading")}</p>
      ) : (
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-sm text-ink-500">{t("service.name")}</label>
            <input
              className="w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("service.name")}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm text-ink-500">{t("service.description")}</label>
            <textarea
              className="w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("service.descriptionHint")}
              rows={4}
            />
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