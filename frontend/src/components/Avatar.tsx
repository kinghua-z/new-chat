import { avatarColor, initial, isAgent, isSystem, platformDisplay } from "../lib/avatar";
import { Icon } from "./Icon";
import { Logo } from "./Logo";

interface AvatarProps {
  id: string;
  name: string;
  platform?: string | null;
  size?: number;
  className?: string;
}

export function Avatar({ id, name, platform, size = 40, className = "" }: AvatarProps) {
  if (isSystem(id)) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded-full bg-ink-100 text-ink-500 ${className}`}
        style={{ width: size, height: size }}
      >
        <Icon name="globe" size={size * 0.5} />
      </div>
    );
  }

  const isBot = isAgent(id);
  const info = isBot ? platformDisplay(platform) : null;

  // Known platform: render platform initial label in colored circle
  if (info) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full ring-1 ring-ink-100 ${className}`}
        style={{ width: size, height: size, backgroundColor: info.color }}
        title={`${info.name}${platform ? ` (${platform})` : ""}`}
      >
        <span
          className="font-bold text-white select-none leading-none"
          style={{ fontSize: size * 0.38 }}
        >
          {info.label}
        </span>
      </div>
    );
  }

  // Agent with unknown platform: site Logo fallback
  if (isBot) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full ${className}`}
        style={{ width: size, height: size }}
        title={platform ?? undefined}
      >
        <Logo size={size} />
      </div>
    );
  }

  // Human / service: colored initial circle
  return (
    <div
      className={`relative flex shrink-0 items-center justify-center rounded-full font-bold text-ink-900 ${className}`}
      style={{
        width: size,
        height: size,
        backgroundColor: avatarColor(id),
        fontSize: size * 0.4,
      }}
    >
      {initial(name)}
    </div>
  );
}
