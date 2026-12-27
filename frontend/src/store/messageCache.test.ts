import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_PER_GROUP, clearMessageCache, readRecent, upsertMessages } from "./messageCache";
import type { Message } from "../lib/types";

function makeMsg(groupId: string, seq: number): Message {
  return {
    id: `${groupId}-${seq}`,
    group_id: groupId,
    seq,
    author: { id: "hum_1", name: "u1", typ: "human" },
    kind: "message",
    content: `msg ${seq}`,
    content_type: "text",
    created_at: new Date().toISOString(),
  };
}

beforeEach(async () => {
  await clearMessageCache();
});

describe("messageCache", () => {
  it("空缓存返回 hasCache=false", async () => {
    const r = await readRecent("g_empty", 50);
    expect(r.hasCache).toBe(false);
    expect(r.messages).toEqual([]);
    expect(r.latestSeq).toBe(0);
  });

  it("写入后按 seq 升序读回", async () => {
    await upsertMessages("g1", [makeMsg("g1", 3), makeMsg("g1", 1), makeMsg("g1", 2)]);
    const r = await readRecent("g1", 100);
    expect(r.hasCache).toBe(true);
    expect(r.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(r.latestSeq).toBe(3);
  });

  it("按 id 幂等写入，重复写不产生重复", async () => {
    const m = makeMsg("g2", 1);
    await upsertMessages("g2", [m]);
    await upsertMessages("g2", [m]);
    const r = await readRecent("g2", 100);
    expect(r.messages.length).toBe(1);
  });

  it("readRecent 只返回最新 limit 条", async () => {
    const msgs = Array.from({ length: 10 }, (_, i) => makeMsg("g3", i + 1));
    await upsertMessages("g3", msgs);
    const r = await readRecent("g3", 3);
    expect(r.messages.map((m) => m.seq)).toEqual([8, 9, 10]);
  });

  it("LRU 裁剪：超出上限淘汰最旧，保留最新 MAX_PER_GROUP 条", async () => {
    const total = MAX_PER_GROUP + 1;
    const msgs = Array.from({ length: total }, (_, i) => makeMsg("g4", i + 1));
    await upsertMessages("g4", msgs);
    const r = await readRecent("g4", MAX_PER_GROUP + 100);
    expect(r.messages.length).toBe(MAX_PER_GROUP);
    // 最旧的 seq=1 被淘汰，保留 2..MAX_PER_GROUP+1
    expect(r.messages[0].seq).toBe(2);
    expect(r.messages[r.messages.length - 1].seq).toBe(total);
    expect(r.latestSeq).toBe(total);
  });
});
