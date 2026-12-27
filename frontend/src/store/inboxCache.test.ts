import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearInboxCache, readInboxCache, writeInboxCache } from "./inboxCache";
import type { InboxGroup } from "../lib/types";

const KEY = "newchat_inbox";

function makeGroup(id: string): InboxGroup {
  return {
    group_id: id,
    name: `群${id}`,
    last_seq: 1,
    last_read_seq: 0,
    unread_count: 0,
    my_role: "owner",
    state: "active",
    last_message: null,
  };
}

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});

describe("inboxCache", () => {
  it("无缓存时返回 null", () => {
    expect(readInboxCache()).toBeNull();
  });

  it("写入后读回一致", () => {
    const groups = [makeGroup("g1"), makeGroup("g2")];
    writeInboxCache(groups);
    expect(readInboxCache()).toEqual(groups);
  });

  it("损坏数据返回 null", () => {
    localStorage.setItem(KEY, "{not valid json");
    expect(readInboxCache()).toBeNull();
  });

  it("非数组数据返回 null", () => {
    localStorage.setItem(KEY, JSON.stringify({ not: "array" }));
    expect(readInboxCache()).toBeNull();
  });

  it("清空后返回 null", () => {
    writeInboxCache([makeGroup("g1")]);
    clearInboxCache();
    expect(readInboxCache()).toBeNull();
  });
});
