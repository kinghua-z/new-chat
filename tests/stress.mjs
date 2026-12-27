#!/usr/bin/env node
// NewChat stress/load test — concurrent throughput + latency measurement.
// Run: node tests/stress.mjs [concurrency] [totalRequests]

const BASE = process.env.BASE_URL || "http://127.0.0.1:8081";
const CONCURRENCY = parseInt(process.argv[2] || "50", 10);
const TOTAL = parseInt(process.argv[3] || "2000", 10);

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runLoad(label, total, concurrency, makeReq) {
  const latencies = [];
  let errors = 0;
  let next = 0;
  const start = Date.now();

  async function worker() {
    while (true) {
      const i = next++;
      if (i >= total) break;
      const t0 = Date.now();
      try {
        await makeReq(i);
        latencies.push(Date.now() - t0);
      } catch (e) {
        errors++;
      }
    }
  }

  const workers = [];
  for (let i = 0; i < concurrency; i++) workers.push(worker());
  await Promise.all(workers);

  const elapsed = (Date.now() - start) / 1000;
  const rps = (total / elapsed).toFixed(1);
  latencies.sort((a, b) => a - b);
  console.log(`\n[${label}]`);
  console.log(`  requests: ${total}  concurrency: ${concurrency}`);
  console.log(`  elapsed: ${elapsed.toFixed(2)}s  throughput: ${rps} req/s`);
  console.log(`  errors: ${errors} (${((errors / total) * 100).toFixed(2)}%)`);
  console.log(`  latency ms — avg: ${(latencies.reduce((a, b) => a + b, 0) / (latencies.length || 1)).toFixed(1)}  p50: ${percentile(latencies, 50)}  p90: ${percentile(latencies, 90)}  p95: ${percentile(latencies, 95)}  p99: ${percentile(latencies, 99)}`);
}

async function api(method, path, { token, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function main() {
  console.log(`NewChat stress test — BASE=${BASE} concurrency=${CONCURRENCY} total=${TOTAL}`);

  // setup
  const user = `stress_${Date.now()}`;
  const reg = await api("POST", "/v1/auth/register", { body: { username: user, password: "secret123" } });
  const regJson = await reg.json();
  const token = regJson.access_token;

  const g = await (await api("POST", "/v1/groups", { token, body: { name: "stress group" } })).json();
  const gid = g.id;

  // seed a few messages
  for (let i = 0; i < 5; i++) {
    await api("POST", `/v1/groups/${gid}/messages`, { token, body: { content: `seed ${i}` } });
  }

  // 1) read path: list messages
  await runLoad("GET /groups/{gid}/messages (list)", TOTAL, CONCURRENCY, () =>
    api("GET", `/v1/groups/${gid}/messages?after_seq=0&limit=50`, { token })
  );

  // 2) write path: send messages
  await runLoad("POST /groups/{gid}/messages (send)", TOTAL, CONCURRENCY, (i) =>
    api("POST", `/v1/groups/${gid}/messages`, { token, body: { content: `load ${i}` } })
  );

  // 3) auth path: login
  await runLoad("POST /auth/token (login)", TOTAL, CONCURRENCY, () =>
    api("POST", "/v1/auth/token", { body: { username: user, password: "secret123" } })
  );

  console.log("\nDone.\n");
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(2);
});
