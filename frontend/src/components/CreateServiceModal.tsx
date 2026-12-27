import { useState } from "react";
import { http } from "../api/client";
import { useI18n } from "../i18n";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { showToast } from "./Toast";

/**
 * 人维度创建 service：输入 name + description，创建成功后一次性展示 sk_ 凭证。
 * 该 key 仅展示一次，关闭后不可再取回（service 用它换 JWT 后调用 OpenAPI）。
 */
export function CreateServiceModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const t = useI18n((s) => s.t);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [apiKey, setApiKey] = useState<string | null>(null);

  function reset() {
    setName("");
    setDescription("");
    setError("");
    setApiKey(null);
    setCreating(false);
  }

  function close() {
    reset();
    onClose();
    onCreated();
  }

  async function create() {
    if (!name.trim() || creating) return;
    setCreating(true);
    setError("");
    try {
      const res = await http.post<{ service_id: string; name: string; api_key: string }>(
        "/services",
        { name: name.trim(), description: description.trim() || undefined },
      );
      setApiKey(res.api_key);
    } catch (e: any) {
      setError(e?.message ?? t("error.network"));
    } finally {
      setCreating(false);
    }
  }

  async function copyKey() {
    if (!apiKey) return;
    await navigator.clipboard.writeText(apiKey);
    showToast(t("service.copied"));
  }

  return (
    <Modal open={open} onClose={close} title={t("service.addTitle")}>
      {apiKey ? (
        <div className="space-y-3">
          <p className="text-sm text-ink-500">{t("service.keyHint")}</p>
          <div className="rounded-[12px] border border-ink-100 bg-ink-50 p-3">
            <p className="mb-1 text-xs font-bold uppercase tracking-wide text-ink-400">{t("service.key")}</p>
            <div className="mb-2 break-all font-mono text-xs leading-relaxed text-ink-900">{apiKey}</div>
            <Button variant="outline" className="w-full" onClick={copyKey}>
              <Icon name="copy" size={14} />
              {t("service.copyKey")}
            </Button>
          </div>
          <Button className="w-full" onClick={close}>
            {t("common.confirm")}
          </Button>
        </div>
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
              rows={3}
            />
          </div>

          {error && <p className="text-sm font-semibold text-pop-red">{error}</p>}

          <Button className="w-full" onClick={create} disabled={creating || !name.trim()}>
            {creating ? t("common.loading") : t("service.addTitle")}
          </Button>
        </div>
      )}
    </Modal>
  );
}