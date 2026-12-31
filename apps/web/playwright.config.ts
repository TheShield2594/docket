import { defineConfig } from "@playwright/test";
import { BASE, PORT } from "./e2e/env";

/**
 * Checks in a browser, against a production build: `pnpm build`, then `pnpm e2e`. The server they start
 * has a new database of its own on the server TEST_DATABASE_URL names, dropped afterwards.
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // Something that only passes the second time is a fault, here or there.
  retries: 0,
  workers: process.env.CI ? 2 : 3,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: BASE, screenshot: "only-on-failure", permissions: ["clipboard-read", "clipboard-write"], actionTimeout: 15_000 },
  webServer: { command: "tsx e2e/serve.ts", port: PORT, timeout: 120_000, stdout: "pipe", gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 } },
});
