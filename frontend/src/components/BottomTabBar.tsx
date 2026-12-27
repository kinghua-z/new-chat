import { Icon } from "./Icon";
import type { IconName } from "./Icon";

export interface TabItem {
  key: string;
  label: string;
  icon: IconName;
  /** 小红点/未读计数，不传或 0 不展示 */
  badge?: number;
}

interface BottomTabBarProps {
  tabs: TabItem[];
  activeKey: string;
  onTabChange: (key: string) => void;
}

export function BottomTabBar({ tabs, activeKey, onTabChange }: BottomTabBarProps) {
  return (
    <nav
      className="shrink-0 flex border-t border-ink-100 bg-white/95 pb-safe backdrop-blur-md md:hidden"
    >
      {tabs.map((tab) => {
        const active = activeKey === tab.key;
        return (
          <button
            key={tab.key}
            onClick={() => onTabChange(tab.key)}
            className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 py-2 transition-all duration-instant ease-smooth active:scale-95 ${
              active ? "text-ink-900" : "text-ink-400"
            }`}
          >
            {/* 图标区域 */}
            <div
              className={`relative flex h-11 w-11 items-center justify-center rounded-[14px] transition-all duration-fast ease-smooth ${
                active
                  ? "bg-[#FFD666]/20 shadow-[0_2px_8px_rgba(255,214,102,0.3)]"
                  : ""
              }`}
            >
              <Icon
                name={tab.icon}
                size={active ? 20 : 19}
                className="transition-all duration-fast"
              />
              {tab.badge !== undefined && tab.badge > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-pop-red px-1 text-[10px] font-bold leading-none text-white animate-badge-pop">
                  {tab.badge > 99 ? "99+" : tab.badge}
                </span>
              )}
            </div>
            {/* 标签 */}
            <span
              className={`text-[10px] font-bold transition-all duration-fast ${
                active ? "opacity-100" : "opacity-60"
              }`}
            >
              {tab.label}
            </span>
            {/* 底部指示条 */}
            {active && (
              <span className="absolute bottom-0 left-1/2 h-[3px] w-5 -translate-x-1/2 rounded-full bg-ink-900" />
            )}
          </button>
        );
      })}
    </nav>
  );
}