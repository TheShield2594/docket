import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Browser, type Page } from "@playwright/test";
import { BASE } from "./env";

export { expect };

/** Everything a page goes to, or tries to, on another origin. A policy that stops it doesn't make it all right. */
export async function outsiders(page: Page): Promise<() => Promise<string[]>> {
  const seen = new Set<string>();
  const add = (url: string) => {
    if (/^(https?|wss?):/.test(url) && new URL(url).host !== new URL(BASE).host) seen.add(url);
  };
  page.on("request", (r) => add(r.url()));
  page.on("websocket", (w) => add(w.url()));
  await page.exposeFunction("__blocked", (what: string) => add(what));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __blocked: (s: string) => void }).__blocked(e.blockedURI)));
  return async () => {
    // Those on the page that haven't been fetched, such as a preconnect.
    for (const url of await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("script[src], link[href], img[src], iframe[src], source[src], video[src], audio[src]")].map((e) => (e as HTMLScriptElement).src || (e as unknown as HTMLLinkElement).href))) add(url);
    return [...seen];
  };
}

export async function accessible(page: Page, what: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    `Accessibility of ${what}`,
  ).toEqual([]);
}

export type Who = "Maria" | "James" | "Lena";
export async function signIn(page: Page, who: Who) {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: new RegExp(who) }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"));
}
/** A page of their own for someone, signed in or not. */
export async function pageFor(browser: Browser, who?: Who, options: Parameters<Browser["newContext"]>[0] = {}): Promise<Page> {
  const page = await (await browser.newContext({ baseURL: BASE, ...options })).newPage();
  page.setDefaultTimeout(15_000);
  if (who) await signIn(page, who);
  return page;
}

export interface Made {
  id: string;
  slug: string;
}
let n = 0;
/** Imports and publishes a form, as an editor. */
export async function makeForm(browser: Browser, title: string, fields: object[], settings: object = {}, pages?: object[]): Promise<Made> {
  const page = await pageFor(browser, "James");
  const unique = `${title} ${process.pid}-${++n}`;
  await page.goto("/docket");
  await page.locator("input[type=file]").setInputFiles({ name: "form.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, title: unique, pages: pages ?? [{ id: "p1", sections: [{ id: "s1", title: "About you", fields }] }], settings })) });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.waitForURL(/forms\/frm_/);
  await page.getByRole("button", { name: /Publish version/ }).click();
  await page.getByText(/is live/).waitFor();
  const made = { id: /frm_\w+/.exec(page.url())![0], slug: (await page.locator(".meta a").first().innerText()).replace("/f/", "") };
  await page.context().close();
  return made;
}

/** Opens a form and waits as long as a person would take, as answers sent at once are taken for spam. */
export async function openForm(page: Page, slug: string) {
  await page.goto(`/f/${slug}`);
  await page.waitForTimeout(3500);
}
/** Sends a response with a name, from a page of its own. */
export async function respond(browser: Browser, slug: string, name: string) {
  const page = await pageFor(browser);
  await openForm(page, slug);
  await page.getByLabel("Your name").fill(name);
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Thank you").waitFor();
  await page.context().close();
}
export const PDF = { name: "pay slip.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 a pay slip") };

/** Pages here fail the test if a script on them goes wrong. */
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await use(errors);
      expect(errors, "errors on the page").toEqual([]);
    },
    { auto: true },
  ],
});
