import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPreviews, mayPreview, readHead, readPage } from "../src/server/previews";
import { createCore } from "../src/server/core";
import { createChat } from "../src/server/chat";
import { createLiveBus } from "../src/server/live";
import { findLinks } from "../src/text";
import { setup, type Setup } from "./helpers";

describe("which links are looked up", () => {
  it("finds links that aren't quoted or in code", () => {
    expect(findLinks("see https://a.org/x, [this](https://b.org) and **https://a.org/x**\n\n> https://quoted.org\n\n`https://code.org`\n\n- https://c.org")).toEqual(["https://a.org/x", "https://b.org", "https://c.org"]);
  });
  it("leaves alone what may be secret, or do something", () => {
    for (const ok of ["https://example.org/news?page=2", "https://example.org/monkey/keyboard"]) expect(mayPreview(ok), ok).toBe(true);
    for (const no of ["https://u:p@example.org", "https://example.org/?token=x", "https://example.org/?reset_token=x", "https://example.org/unsubscribe/1", "https://example.org/unsubscribe.html", "https://example.org/?resetToken=x", "https://example.org/invite/abc", "mailto:a@b.org", "https://github.com/a/b/pull/1", `https://example.org/${"x".repeat(1600)}`]) expect(mayPreview(no), no).toBe(false);
    expect(mayPreview("https://docket.example/notes/1", "https://docket.example")).toBe(false);
  });
});

describe("what a page says it is", () => {
  it("reads titles and descriptions as plain text", () => {
    expect(readHead(`<title>Old</title><META content='It&#39;s &amp; new' property="og:title"><meta name="description" content="About &lt;b&gt;it&lt;/b&gt;">`, "www.a.org")).toEqual({ title: "It's & new", description: expect.stringContaining("About") as string, site: "a.org" });
    expect(readHead("<title lang=en>\n Just this </title>", "a.org")).toMatchObject({ title: "Just this", description: "" });
    expect(readHead("<p>nothing</p>", "a.org")).toBeNull();
    expect(readHead(`<title>${"x".repeat(900)}</title>`, "a.org")!.title).toHaveLength(200);
  });
  it("isn't slowed down by a page made for that", () => {
    const began = Date.now();
    for (const x of ["<meta ", "<title ", "<meta content=\"", "<meta charset"]) readHead(x.repeat(40_000), "a.org");
    expect(Date.now() - began).toBeLessThan(1500);
  });
});

const h = (await setup()) as Setup;
describe.skipIf(!h)("fetching pages", () => {
  let server: Server;
  let base = "";
  const asked: string[] = [];
  const rules = { allowHttp: true, allowed: ["127.0.0.1"] };
  beforeAll(async () => {
    server = createServer((req, res) => {
      asked.push(req.url!);
      const html = (text: string, headers = {}) => res.writeHead(200, { "content-type": "text/html", ...headers }).end(text);
      if (req.url!.startsWith("/page")) return html("<title>A page</title>");
      if (req.url === "/moved") return res.writeHead(302, { location: "/page" }).end();
      if (req.url === "/sly") return res.writeHead(302, { location: "/unsubscribe/1" }).end();
      if (req.url === "/loop") return res.writeHead(302, { location: "/loop" }).end();
      if (req.url === "/inside") return res.writeHead(302, { location: "http://10.0.0.1/admin" }).end();
      if (req.url === "/latin") return html(Buffer.from("<title>caf\u00e9</title>", "latin1") as unknown as string, { "content-type": "text/html; charset=iso-8859-1" });
      if (req.url === "/picture") return res.writeHead(200, { "content-type": "image/png" }).end("x");
      if (req.url === "/slow") return void res.writeHead(200, { "content-type": "text/html" }).write("<title>");
      if (req.url === "/endless") {
        res.writeHead(200, { "content-type": "text/html" }).write("<title>Long</title>");
        const more = () => { while (!res.destroyed && res.write("x".repeat(65536))); };
        res.on("drain", more);
        return more();
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await h?.drop();
  });
  const title = async (path: string, ms?: number) => ((p) => p && readHead(p.html, p.host)?.title)(await readPage(base + path, { rules }, ms));

  it("follows a few redirects, and reads only the start of a page", async () => {
    expect(await title("/page")).toBe("A page");
    expect(await title("/moved")).toBe("A page");
    expect(await title("/latin")).toBe("café");
    expect(await title("/endless")).toBe("Long");
    for (const x of ["/loop", "/picture", "/missing", "/sly"]) expect(await title(x), x).toBeNull();
    // Not even asked for.
    expect(asked).not.toContain("/unsubscribe/1");
    expect(await title("/slow", 300)).toBeNull();
  });
  it("never reaches a private network, not even through a redirect or a name", async () => {
    expect(await readPage(`${base}/page`)).toBeNull();
    expect(await readPage("https://127.0.0.1/")).toBeNull();
    expect(await readPage("https://169.254.169.254/latest/meta-data")).toBeNull();
    expect(await readPage(`${base}/inside`, { rules })).toBeNull();
    let looked = 0;
    expect(await readPage("https://sneaky.example/", { resolve: (_h, _o, done) => (looked++, done(null, [{ address: "10.0.0.5", family: 4 }])) })).toBeNull();
    expect(looked).toBe(1);
  });
  it("asks once, and shows it to whoever can read the message", async () => {
    const core = createCore({ db: h.db, auth: h.auth });
    const chat = createChat(core);
    const previews = createPreviews(core, chat, { rules });
    const c = await h.team.chat.createChannel(h.maria, { name: "links", isPrivate: true });
    const m = await h.team.chat.post(h.maria, c.id, `look ${base}/page and ${base}/missing`);
    const first = await previews.of(h.maria, [m]);
    expect(first).toEqual({ shown: new Map([[m.id, []]]), missing: [`${base}/page`, `${base}/missing`] });
    asked.length = 0;
    await Promise.all([1, 2, 3].map(() => previews.fetch(h.maria, c.id, first.missing)));
    expect(asked.sort()).toEqual(["/missing", "/page"]);
    expect(await previews.of(h.maria, [m])).toEqual({ shown: new Map([[m.id, [{ url: `${base}/page`, title: "A page", description: "", site: "127.0.0.1" }]]]), missing: [] });
    await expect(previews.fetch(h.james, c.id, first.missing)).rejects.toMatchObject({ code: "not_found" });
    // Nor does a guest's message get one.
    expect(await previews.of(h.maria, [{ ...m, guestName: "Ann" }])).toEqual({ shown: new Map(), missing: [] });
    // Another workspace learns nothing of what was linked here.
    expect((await previews.of(h.other, [m])).missing).toHaveLength(2);
    await expect(h.team.chat.setPreviews(h.james, m.id, false)).rejects.toMatchObject({ code: "not_found" });
    await h.team.chat.setPreviews(h.maria, m.id, false);
    expect((await previews.of(h.maria, (await h.team.chat.messages(h.maria, c.id)).messages)).shown.size).toBe(0);
    expect(await createPreviews(core, chat, undefined).of(h.maria, [m])).toEqual({ shown: new Map(), missing: [] });
  });

  it("tells every channel the link is in, and only its own people", async () => {
    const core = createCore({ db: h.db, auth: h.auth });
    const chat = createChat(core);
    const url = `${base}/page?shared`;
    const a = await h.team.chat.createChannel(h.maria, { name: "link-a", isPrivate: true });
    const b = await h.team.chat.createChannel(h.james, { name: "link-b", isPrivate: true });
    await h.team.chat.post(h.maria, a.id, url);
    await h.team.chat.post(h.james, b.id, url);
    const bus = createLiveBus(h);
    const got: string[] = [];
    await bus.subscribe(h.maria, (e) => void got.push(`maria ${e.id}`));
    await bus.subscribe(h.james, (e) => void got.push(`james ${e.id}`));
    await createPreviews(core, chat, { rules }).fetch(h.maria, a.id, [url]);
    await expect.poll(() => [...got].sort(), { timeout: 3000 }).toEqual([`james ${b.id}`, `maria ${a.id}`]);
    await bus.close();
  });
});
