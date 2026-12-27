import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 1, // serial to avoid cross-test data races on the shared backend
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:5173",
    channel: "chrome",
    headless: true,
    locale: "zh-CN",
    viewport: { width: 1280, height: 800 },
    launchOptions: {
      args: [
        "--no-sandbox",
        "--disable-breakpad",
        "--disable-crash-reporter",
        "--disable-dev-shm-usage",
      ],
    },
  },
});
