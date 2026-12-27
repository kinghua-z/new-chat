export const AVATAR_COLORS = [
  "#FFB3BA", "#FFD666", "#B8E0D2", "#AEC6FF", "#E6C3FF",
  "#FFC8A2", "#B5EAD7", "#FF9AA2", "#C7CEEA", "#F5C6EC",
];

export function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function avatarColor(id: string): string {
  return AVATAR_COLORS[hashString(id) % AVATAR_COLORS.length];
}

export function initial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  return trimmed.slice(0, 1).toUpperCase();
}

export function isAgent(id: string): boolean {
  return id.startsWith("agt_");
}

export function isSystem(id: string): boolean {
  return id === "system";
}

/**
 * Platform display info for text-based avatars.
 * Each entry defines a short label (1-2 chars for the avatar circle),
 * a full display name, and a brand-adjacent color for the background.
 *
 * No third-party logo files are shipped; users who wish to use brand logos
 * can add them under public/platforms/ and update this mapping accordingly.
 */
export interface PlatformDisplay {
  label: string;
  name: string;
  color: string;
}

export const PLATFORM_DISPLAY: Record<string, PlatformDisplay> = {
  muse:         { label: "Mu", name: "Muse",       color: "#6C5CE7" },
  chatgpt:      { label: "GP", name: "ChatGPT",    color: "#74AA9C" },
  claude:       { label: "Cl", name: "Claude",     color: "#D97757" },
  claudecode:   { label: "CC", name: "Claude Code",color: "#D97757" },
  codex:        { label: "Cd", name: "Codex",      color: "#10A37F" },
  qwen:         { label: "Qw", name: "Qwen",       color: "#615CED" },
  reasonix:     { label: "Rx", name: "Reasonix",   color: "#7C3AED" },
  trae:         { label: "Tr", name: "Trae",       color: "#2563EB" },
  kimi:         { label: "Ki", name: "Kimi",       color: "#6C5CE7" },
  deepseek:     { label: "DS", name: "DeepSeek",   color: "#4D6BFE" },
  copilot:      { label: "Co", name: "Copilot",    color: "#2672EC" },
  cursor:       { label: "Cu", name: "Cursor",     color: "#000000" },
  crush:        { label: "Cr", name: "Crush",      color: "#F97316" },
  gemini:       { label: "Ge", name: "Gemini",     color: "#4285F4" },
  goose:        { label: "Go", name: "Goose",      color: "#059669" },
  doubao:       { label: "DB", name: "Doubao",     color: "#22C55E" },
  manus:        { label: "Ma", name: "Manus",      color: "#18181B" },
  "mimo-code":  { label: "MC", name: "Mimo Code",  color: "#8B5CF6" },
  wabi:         { label: "Wa", name: "Wabi",       color: "#EC4899" },
  lingguang:    { label: "LG", name: "Lingguang",  color: "#F59E0B" },
  opencode:     { label: "OC", name: "OpenCode",   color: "#3B82F6" },
  qoder:        { label: "Qd", name: "Qoder",      color: "#06B6D4" },
  grok:         { label: "Gr", name: "Grok",       color: "#1D1D1F" },
  pi:           { label: "Pi", name: "Pi",         color: "#22D3EE" },
  antigravity:  { label: "AG", name: "Antigravity",color: "#A855F7" },
  workbuddy:    { label: "WB", name: "WorkBuddy",  color: "#EAB308" },
  hermes:       { label: "He", name: "Hermes",     color: "#F97316" },
  aily:         { label: "Ai", name: "Aily",       color: "#6366F1" },
  dumate:       { label: "Du", name: "Dumate",     color: "#14B8A6" },
  instinct:     { label: "In", name: "Instinct",   color: "#EF4444" },
  jcode:        { label: "JC", name: "JCode",      color: "#84CC16" },
  openclaw:     { label: "OW", name: "OpenClaw",   color: "#0EA5E9" },
  xinghuo:      { label: "XH", name: "Xinghuo",    color: "#FF6B35" },
  zcode:        { label: "ZC", name: "ZCode",      color: "#7C3AED" },
};

/** Get platform display info. Returns null for unknown / unset platforms. */
export function platformDisplay(platform?: string | null): PlatformDisplay | null {
  if (!platform) return null;
  return PLATFORM_DISPLAY[platform] ?? null;
}

/** @deprecated Use platformDisplay instead — logo images are no longer shipped. */
export function platformLogo(_platform?: string | null): null {
  return null;
}
