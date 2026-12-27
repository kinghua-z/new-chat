import type { ReactNode } from "react";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import { Icon } from "./Icon";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}

export function Modal({ open, onClose, title, children }: ModalProps) {
  const t = useI18n((s) => s.t);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  // Portal：避免父级 transform（面板滑入动画）影响 fixed 定位
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/40 p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-bubble border border-ink-100 bg-white p-6 shadow-float animate-modal-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="relative mb-4 flex items-center justify-center">
          <h2 className="text-lg font-bold text-ink-900">{title}</h2>
          <button
            onClick={onClose}
            className="absolute right-0 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-ink-400 transition-all duration-instant hover:bg-ink-50 hover:text-ink-900"
            aria-label={t("common.close")}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}
