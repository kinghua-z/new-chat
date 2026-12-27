import { useState, useRef, useEffect } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../store/auth";
import { useI18n } from "../i18n";
import { avatarColor } from "../lib/avatar";
import { Icon } from "./Icon";

interface AvatarMenuProps {
  onLogout: () => void;
}

export function AvatarMenu({ onLogout }: AvatarMenuProps) {
  const user = useAuth((s) => s.user);
  const t = useI18n((s) => s.t);
  const lang = useI18n((s) => s.lang);
  const setLang = useI18n((s) => s.setLang);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target as Node) &&
        btnRef.current &&
        !btnRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  const initial = user?.name?.slice(0, 1).toUpperCase() ?? "?";
  const name = user?.name ?? "";

  return (
    <div className="relative">
      <button
        ref={btnRef}
        onClick={() => setOpen(!open)}
        className="flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold text-ink-900 ring-2 ring-ink-100 transition-all duration-instant ease-smooth hover:ring-ink-300 active:scale-95"
        style={{ backgroundColor: avatarColor(user?.id ?? "") }}
        aria-label={t("nav.profile")}
      >
        {initial}
      </button>

      {/* 下拉菜单 */}
      {open && (
        <>
          {/* 遮罩层 */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setOpen(false)}
          />
          <div
            ref={menuRef}
            className="absolute right-0 top-full z-50 mt-2 w-56 animate-grow-up rounded-[16px] border border-ink-100 bg-white p-1.5 shadow-float"
          >
            {/* 用户信息 */}
            <div className="mb-1 flex items-center gap-3 rounded-[12px] bg-ink-50 px-3 py-2.5">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-ink-900"
                style={{ backgroundColor: avatarColor(user?.id ?? "") }}
              >
                {initial}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-ink-900">{name}</p>
                <p className="text-xs text-ink-500">{t("nav.profile")}</p>
              </div>
            </div>

            <div className="my-1 h-px bg-ink-100" />

            {/* 文档 */}
            <Link
              to="/docs"
              onClick={() => setOpen(false)}
              className="flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm font-bold text-ink-700 transition-colors duration-instant hover:bg-ink-50"
            >
              <Icon name="book" size={16} className="text-ink-500" />
              {t("nav.docs")}
            </Link>

            {/* 语言切换 */}
            <button
              onClick={() => {
                setLang(lang === "zh" ? "en" : "zh");
                setOpen(false);
              }}
              className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm font-bold text-ink-700 transition-colors duration-instant hover:bg-ink-50"
            >
              <Icon name="globe" size={16} className="text-ink-500" />
              <span className="flex-1 text-left">{lang === "zh" ? "English" : "中文"}</span>
              <span className="text-xs text-ink-400">{lang.toUpperCase()}</span>
            </button>

            <div className="my-1 h-px bg-ink-100" />

            {/* 退出登录 */}
            <button
              onClick={() => {
                setOpen(false);
                onLogout();
              }}
              className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-sm font-bold text-pop-red transition-colors duration-instant hover:bg-pop-red/5"
            >
              <Icon name="logout" size={16} />
              {t("auth.logout")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}