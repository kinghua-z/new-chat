import Dexie, { type Table } from "dexie";
import type { Message } from "../lib/types";

/**
 * 单群消息缓存的同步水位：记录当前已缓存的 seq 区间，用于增量拉取游标。
 * 消息本体（Message）按 id 幂等 upsert，本表只存元信息。
 */
interface GroupMeta {
  group_id: string; // 主键
  latest_seq: number; // 已缓存的最大 seq（增量拉取游标）
  oldest_seq: number; // 已缓存的最小 seq
  msg_count: number; // 当前缓存条数
  updated_at: number; // 最近写入时间戳（ms）
}

/** 单群缓存上限（已确认：最近 500 条，超出 LRU 淘汰最旧） */
export const MAX_PER_GROUP = 500;

class ChatCacheDB extends Dexie {
  messages!: Table<Message, string>;
  groups_meta!: Table<GroupMeta, string>;

  constructor() {
    super("newchat_cache");
    this.version(1).stores({
      // 主键 id；复合索引 [group_id+seq] 支持「按群按 seq 范围查询/排序/裁剪」
      messages: "id, [group_id+seq]",
      groups_meta: "group_id",
    });
  }
}

const db = new ChatCacheDB();

/** 缓存是否可用：IndexedDB 在隐私模式等场景可能打开失败，此时整体降级为纯网络模式 */
let cacheEnabled = true;
db.open().catch(() => {
  cacheEnabled = false;
});

/** 取某群最近 limit 条消息（按 seq 升序返回），以及该群缓存水位 */
export async function readRecent(
  groupId: string,
  limit: number
): Promise<{ messages: Message[]; latestSeq: number; hasCache: boolean }> {
  if (!cacheEnabled) return { messages: [], latestSeq: 0, hasCache: false };
  try {
    const range = db.messages
      .where("[group_id+seq]")
      .between([groupId, Dexie.minKey], [groupId, Dexie.maxKey]);
    // 先倒序取最新 limit 条，再反转回升序
    const rows = await range.reverse().limit(limit).toArray();
    rows.reverse();
    const meta = await db.groups_meta.get(groupId);
    return {
      messages: rows,
      latestSeq: meta?.latest_seq ?? rows[rows.length - 1]?.seq ?? 0,
      hasCache: rows.length > 0,
    };
  } catch {
    return { messages: [], latestSeq: 0, hasCache: false };
  }
}

/** 批量幂等写入消息（按 id upsert，多 Tab 重复写无害），随后做 LRU 裁剪 */
export async function upsertMessages(groupId: string, msgs: Message[]): Promise<void> {
  if (!cacheEnabled || msgs.length === 0) return;
  try {
    await db.messages.bulkPut(msgs);
    await trimGroup(groupId);
  } catch {
    /* 缓存写失败不影响主流程 */
  }
}

/** LRU 裁剪：单群只保留最新 MAX_PER_GROUP 条，并刷新水位元信息 */
async function trimGroup(groupId: string): Promise<void> {
  const range = () =>
    db.messages
      .where("[group_id+seq]")
      .between([groupId, Dexie.minKey], [groupId, Dexie.maxKey]);

  const count = await range().count();
  if (count > MAX_PER_GROUP) {
    const excess = count - MAX_PER_GROUP;
    const oldest = await range().limit(excess).toArray();
    await db.messages.bulkDelete(oldest.map((m) => m.id));
  }

  const oldest = await range().first();
  const latest = await range().last();
  await db.groups_meta.put({
    group_id: groupId,
    latest_seq: latest?.seq ?? 0,
    oldest_seq: oldest?.seq ?? 0,
    msg_count: Math.min(count, MAX_PER_GROUP),
    updated_at: Date.now(),
  });
}

/** 清空整个缓存（退出登录 / 切换账号时调用） */
export async function clearMessageCache(): Promise<void> {
  if (!cacheEnabled) return;
  try {
    await Promise.all([db.messages.clear(), db.groups_meta.clear()]);
  } catch {
    /* 忽略 */
  }
}
