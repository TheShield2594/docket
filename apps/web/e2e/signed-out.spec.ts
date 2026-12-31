import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "./kit";

/** What test/guards.test.ts says is open to anyone, and why. */
const OPEN = ["/api/health GET", "/api/docket/mail-off", "/api/notifications/off", "/api/notifications/devices GET", "/api/f/"];

test("no route answers someone who isn't signed in", async ({ request }) => {
  const root = resolve(import.meta.dirname, "../app/api");
  const tried: string[] = [];
  const answered: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("route.ts"))) {
    const path = `/api/${file.replace(/\/route\.ts$/, "").replace(/\[\w+\]/g, "nothing")}`;
    for (const [, method] of readFileSync(`${root}/${file}`, "utf8").matchAll(/^export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE)\b/gm)) {
      const what = `${path} ${method}`;
      if (OPEN.some((o) => what.startsWith(o))) continue;
      const res = await request.fetch(path, { method: method!, maxRedirects: 0, ...(method === "GET" ? {} : { data: {} }) });
      const sentToSignIn = [302, 303, 307].includes(res.status()) && new URL(res.headers().location!, "http://x").pathname === "/sign-in";
      if (![401, 403].includes(res.status()) && !sentToSignIn) answered.push(`${what}: ${res.status()} ${res.headers().location ?? ""}`);
      tried.push(what);
    }
  }
  expect(answered).toEqual([]);
  expect(tried.length).toBeGreaterThan(30);
});

test("nor does a page of the app", async ({ page }) => {
  for (const path of ["/docket", "/docket/responses", "/docket/blocks", "/docket/forms/nothing", "/settings", "/today"]) {
    await page.goto(path);
    expect(new URL(page.url()).pathname, path).toBe("/sign-in");
  }
});
