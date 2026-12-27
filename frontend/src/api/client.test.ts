import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "./client";

function mockFetch(status: number, data: unknown) {
  const fn = vi.fn().mockResolvedValue({
    status,
    ok: status >= 200 && status < 300,
    text: async () => JSON.stringify(data),
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("profile api client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("GET /agents/:id/profile 使用正确路径与方法", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const fetchMock = mockFetch(200, { agent_id: "agt_1", owner_id: "hum_1" });

    await http.get("/agents/agt_1/profile");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/v1/agents/agt_1/profile");
    expect(init.method).toBe("GET");
  });

  it("PUT /agents/:id/profile 序列化 name 与 persona", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    const fetchMock = mockFetch(200, {});

    await http.put("/agents/agt_1/profile", { name: "新名字", persona: "你是助手" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/v1/agents/agt_1/profile");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({ name: "新名字", persona: "你是助手" });
  });
});
