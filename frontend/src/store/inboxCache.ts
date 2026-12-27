import type { Group, InboxGroup } from "../lib/types";

/**
 * 会话列表（inbox）首屏缓存。
 * 数据量极小（几十个群、几 KB），用 localStorage 同步读写即可；
 * 这里只是「刷新瞬间的占位」，会立刻被下一次 /me/groups 轮询覆盖，不追求强一致。
 */
const KEY = "newchat_inbox";
const ACTIVE_KEY = "newchat_active_group";

export function readInboxCache(): InboxGroup[] | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as InboxGroup[]) : null;
  } catch {
    return null;
  }
}

export function writeInboxCache(groups: InboxGroup[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(groups));
  } catch {
    /* 存储满/被禁用时忽略 */
  }
}

export function clearInboxCache(): void {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* 忽略 */
  }
}

/**
 * 当前打开的群（activeGroup）首屏缓存。
 * 让 ChatView 在刷新瞬间就能挂载并触发消息缓存（IndexedDB）首屏直渲，
 * 不必等 /me/groups + /groups/:id 串行返回；后台会再拉新数据覆盖。
 */
export function readActiveGroupCache(): Group | null {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.id === "string" ? (parsed as Group) : null;
  } catch {
    return null;
  }
}

export function writeActiveGroupCache(group: Group | null): void {
  try {
    if (group) {
      localStorage.setItem(ACTIVE_KEY, JSON.stringify(group));
    } else {
      localStorage.removeItem(ACTIVE_KEY);
    }
  } catch {
    /* 忽略 */
  }
}
