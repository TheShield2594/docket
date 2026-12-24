import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AccountChange, type MailTransport } from "../src/server";
import { cleanHtml, originalCsp, traitsOf } from "../src/server/mail/html";
import { setup, type Setup } from "./helpers";

describe("mail as its sender laid it out", () => {
  const off = (html: string) => cleanHtml(html, { images: false }).split("<body>")[1]!;
  const on = (html: string) => cleanHtml(html, { images: true, ownHost: "docket.test" }).split("<body>")[1]!;

  it("drops everything that could run or lead somewhere by itself", () => {
    const bad = [
      `<script>steal()</script>`, `<img src=x onerror=steal()>`, `<svg onload=steal()><script>steal()</script></svg>`, `<math><mtext><style><img src onerror=steal()></style></math>`,
      `<iframe src="https://e.vil"></iframe>`, `<object data="https://e.vil"></object>`, `<embed src="https://e.vil">`, `<meta http-equiv="refresh" content="0;url=https://e.vil">`, `<base href="https://e.vil/">`,
      `<link rel="stylesheet" href="https://e.vil/a.css">`, `<form action="https://e.vil"><input name="password"><button>Go</button></form>`, `<a href="javascript:steal()">x</a>`, `<a href="java\nscript:steal()">x</a>`, `<a href="data:text/html,<script>steal()</script>">x</a>`,
      `<video src="https://e.vil"></video>`, `<body onload="steal()">`, `<p onclick="steal()" id="top">`, `<noscript><p title="</noscript><img src=x onerror=steal()>">`,
    ];
    for (const html of bad) {
      const out = on(html);
      expect(out, html).not.toMatch(/<(?:script|iframe|object|embed|meta|base|link|form|input|button|svg|math|video|noscript)\b/i);
      // Quoted values may say anything: what's left of a tag without them may not.
      expect(out.replace(/"[^"]*"/g, ""), html).not.toMatch(/<[^>]+\son\w+\s*=/i);
      expect(out, html).not.toMatch(/(?:href|src)="(?!https:|mailto:)/i);
    }
  });

  it("keeps the layout, and opens links in a new tab", () => {
    const out = off(`<style>.a{color:red}</style><table bgcolor="#eee"><tr><td colspan="2" style="padding:4px"><font color="red">Hi</font></td></tr></table><a href="https://x.org/?a=1&amp;b=2" target="_self">Go</a><a href="//x.org">No scheme</a>`);
    expect(out).toContain(".a{color:red}");
    expect(out).toContain(`<td colspan="2" style="padding:4px"><font color="red">Hi</font></td>`);
    expect(out).toContain(`<a target="_blank" href="https://x.org/?a=1&amp;b=2" rel="noopener noreferrer nofollow">Go</a>`);
  });

  it("loads images from the web only when asked, and never from here", () => {
    const html = `<img src="https://t.x/p.gif" alt="Logo" srcset="https://t.x/2.gif 2x"><img src="//t.x/q.gif"><img src="http://t.x/r.gif"><img src="https://docket.test/api/x"><img src="/api/x"><img src="cid:a@b"><img src="cid:none"><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="file:///etc/passwd">`;
    expect(off(html)).not.toMatch(/src|t\.x/);
    expect([...on(html).matchAll(/src="([^"]*)"/g)].map((m) => m[1])).toEqual(["https://t.x/p.gif", "https://t.x/q.gif", "https://t.x/r.gif"]);
    expect(cleanHtml(html, { images: false, inline: new Map([["a@b", "data:image/png;base64,AAAA"]]) })).toContain(`<img src="data:image/png;base64,AAAA"`);
  });

  it("has a policy under which nothing runs, and nothing loads until it's asked for", () => {
    expect(originalCsp(false)).toContain("default-src 'none'");
    expect(originalCsp(false)).not.toMatch(/https:|allow-scripts|allow-forms|allow-top/);
    expect(originalCsp(true)).toContain("img-src data: https:");
    expect(originalCsp(true)).not.toMatch(/allow-scripts|allow-forms|allow-top/);
  });

  it("can tell a letter from a layout, and copes with a lot of tags", () => {
    expect(traitsOf("<div>Hi<br>there</div>")).toEqual({ rich: false, remote: false });
    expect(traitsOf(`<table><tr><td><img alt="" src='https://t.x/p'>`)).toEqual({ rich: true, remote: true });
    expect(traitsOf(`<div style="background:url(https://t.x/p)">`)).toEqual({ rich: false, remote: true });
    expect(traitsOf(`<img src="cid:a">`)).toEqual({ rich: true, remote: false });
    const start = Date.now();
    cleanHtml("<div>".repeat(150_000), { images: false });
    cleanHtml("<img src=".repeat(100_000), { images: false });
    for (const html of ["<img ".repeat(200_000), `<img ${"src ".repeat(250_000)}`, `<img src=${" ".repeat(1_000_000)}`, `url(${" ".repeat(1_000_000)}`, "url(".repeat(250_000)]) traitsOf(html);
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const inbox: string[] = [];
let asked: AccountChange[] = [];
const transport: MailTransport = {
  verify: async () => {},
  async receive(_c, _a, cursor, each) {
    for (const [i, raw] of inbox.entries()) if (i + 1 > cursor.lastUid) await each({ uid: i + 1, source: Buffer.from(raw), envelope: { from: "", subject: "", messageId: "", date: new Date() } }, "1");
  },
  look: async () => {},
  change: async (_c, _a, changes) => (asked.push(...changes), changes.map(() => null)),
  send: async () => {},
};
const server = { user: "desk", password: "p", imap: { host: "mail.test", port: 993, secure: true }, smtp: { host: "mail.test", port: 465, secure: true } };
const h = (await setup(transport)) as Setup;

describe.skipIf(!h)("sorting mail", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  let desk = "";
  let own = "";
  let n = 0;
  const arrive = async (subject: string, headers = "", body = "Hello") => {
    inbox.push(`From: Ada <ada@x.org>\r\nTo: d@example.test\r\nSubject: ${subject}\r\nMessage-ID: <s${++n}@x.org>\r\nDate: ${new Date(Date.now() - 86_400_000 + n * 1000).toUTCString()}\r\n${headers}\r\n${body}`);
    await team.mail.check(james);
    return (await team.mail.threads(james, { mailboxId: desk })).find((t) => t.subject === subject)!.id;
  };
  const list = async (view: "inbox" | "snoozed" | "archive" | "trash" | "all" | "flagged", labelId?: string) => (await team.mail.threads(james, { mailboxId: desk, view, labelId })).map((t) => t.subject);
  const due = (id: string) => h.pool.query("update team_mail_threads set snoozed_until = now() - interval '1 second' where id = $1", [id]);
  beforeAll(async () => {
    desk = await team.mail.addMailbox(maria, { name: "Desk", address: "d@example.test", shared: true, server });
    own = await team.mail.addMailbox(james, { name: "James", address: "j@example.test", shared: false });
  });

  describe("labels", () => {
    it("are a person's own, or everyone's for shared mailboxes", async () => {
      const id = await arrive("Labelled");
      const shared = await team.mail.addLabel(james, { name: "  Urgent   now ", shared: true });
      const mine = await team.mail.addLabel(james, { name: "Private", shared: false });
      expect(await team.mail.labels(james)).toEqual([{ id: mine, name: "Private", shared: false }, { id: shared, name: "Urgent now", shared: true }]);
      expect(await team.mail.labels(maria)).toEqual([{ id: shared, name: "Urgent now", shared: true }]);
      expect(await team.mail.labels(other)).toEqual([]);
      await expect(team.mail.addLabel(maria, { name: "urgent NOW", shared: true })).rejects.toThrow("already");
      await team.mail.addLabel(maria, { name: "Private", shared: false });
      await expect(team.mail.addLabel(lena, { name: "x", shared: true })).rejects.toThrow("access");
      await expect(team.mail.addLabel(james, { name: " ", shared: true })).rejects.toThrow();

      await expect(team.mail.setLabel(james, [id], mine, true)).rejects.toThrow("your own mailboxes");
      await expect(team.mail.setLabel(maria, [id], mine, true)).rejects.toMatchObject({ code: "not_found" });
      await expect(team.mail.setLabel(other, [id], shared, true)).rejects.toMatchObject({ code: "not_found" });
      await expect(team.mail.setLabel(lena, [id], shared, true)).rejects.toThrow("access");
      expect(await team.mail.setLabel(james, [id, id, "gone"], shared, true)).toEqual({ done: 1, left: ["gone"], why: expect.any(String) });
      expect(await list("all", shared)).toEqual(["Labelled"]);
      expect((await team.mail.thread(maria, id)).labels).toEqual([{ id: shared, name: "Urgent now", shared: true }]);
      expect((await team.mail.threads(maria, { mailboxId: desk }))[0]!.labels).toHaveLength(1);
      // Someone else's label can't be used to look through mail.
      expect(await team.mail.threads(maria, { labelId: mine, view: "all" })).toEqual([]);

      await team.mail.renameLabel(maria, shared, "Soon");
      await expect(team.mail.renameLabel(maria, mine, "Seen")).rejects.toMatchObject({ code: "not_found" });
      await team.mail.setLabel(maria, [id], shared, false);
      expect(await list("all", shared)).toEqual([]);
      await team.mail.setLabel(maria, [id], shared, true);
      await team.mail.removeLabel(maria, shared);
      expect((await team.mail.thread(james, id)).labels).toEqual([]);
    });

    it("on someone's own mail aren't seen by people it's shared with", async () => {
      await team.mail.addMailbox(maria, { name: "M", address: "m@example.test", shared: false });
      const m = await team.mail.compose(james, { mailboxId: own, to: "m@example.test", subject: "Mine", text: "x" });
      const label = await team.mail.addLabel(james, { name: "Quiet", shared: false });
      await team.mail.setLabel(james, [m.threadId], label, true);
      const channel = await team.chat.createChannel(james, { name: "labels", memberIds: [maria.user.id] });
      await team.shares.share(james, { kind: "thread", id: m.threadId }, channel.id);
      expect((await team.mail.thread(james, m.threadId)).labels).toHaveLength(1);
      expect((await team.mail.thread(maria, m.threadId)).labels).toEqual([]);
    });
  });

  describe("snoozing", () => {
    const soon = () => new Date(Date.now() + 3_600_000);
    it("takes mail out of the inbox until its time, then puts it on top, unread", async () => {
      const id = await arrive("Sleepy");
      await arrive("Newer");
      await team.mail.setUnread(james, id, false);
      const unread = async () => (await team.mail.mailboxes(james)).find((b) => b.id === desk)!.unread;
      await team.mail.snooze(james, id, soon());
      const before = await unread();
      expect(await list("inbox")).not.toContain("Sleepy");
      expect(await list("snoozed")).toEqual(["Sleepy"]);
      expect(await team.mail.wake()).toBe(0);
      await due(id);
      expect(await team.mail.wake()).toBe(1);
      expect(await team.mail.wake()).toBe(0);
      expect((await list("inbox"))[0]).toBe("Sleepy");
      expect(await unread()).toBe(before + 1);
      const notes = await h.pool.query("select user_id, excerpt from team_notifications where entity_id = $1", [id]);
      expect(notes.rows).toEqual([{ user_id: james.user.id, excerpt: "Back in the inbox: Sleepy" }]);
    });

    it("ends when it's answered, archived, deleted or put back", async () => {
      const id = await arrive("Early");
      const nap = () => team.mail.snooze(james, id, soon());
      await nap();
      inbox.push(`From: ada@x.org\r\nSubject: Re: Early\r\nMessage-ID: <early2@x.org>\r\nIn-Reply-To: <s${n}@x.org>\r\n\r\nSooner`);
      await team.mail.check(james);
      expect(await list("inbox")).toContain("Early");
      await nap();
      await team.mail.setArchived(james, id, true);
      expect([await list("snoozed"), (await list("archive")).includes("Early")]).toEqual([[], true]);
      await nap();
      expect([await list("snoozed"), (await list("archive")).includes("Early")]).toEqual([["Early"], false]);
      await team.mail.setTrashed(james, id, true);
      expect(await list("snoozed")).toEqual([]);
      await expect(nap()).rejects.toThrow("trash");
      await team.mail.setTrashed(james, id, false);
      await nap();
      await team.mail.snooze(james, id, null);
      expect(await list("inbox")).toContain("Early");
    });

    it("needs a time to come, and someone who works from the mailbox", async () => {
      const id = await arrive("Guarded");
      for (const t of [new Date(NaN), new Date(0), new Date("2999-01-01")]) await expect(team.mail.snooze(james, id, t)).rejects.toThrow("in the future");
      await expect(team.mail.snooze(lena, id, soon())).rejects.toThrow("access");
      await expect(team.mail.snooze(other, id, soon())).rejects.toMatchObject({ code: "not_found" });
    });
  });

  it("does things to several at once, and in the account too", async () => {
    const ids = [await arrive("Bulk 1"), await arrive("Bulk 2")];
    await team.mail.setWritesBack(maria, desk, true);
    asked = [];
    expect(await team.mail.fileAll(james, [...ids, "gone"], "flag")).toMatchObject({ done: 2, left: ["gone"] });
    expect(await team.mail.fileAll(james, ids, "flag")).toEqual({ done: 0, left: [], why: null });
    await team.mail.fileAll(james, ids, "archive");
    await team.mail.pushChanges();
    expect(asked.map((c) => ({ flagged: c.flagged, place: c.place, seen: c.seen }))).toEqual([1, 2].map(() => ({ flagged: true, place: "archive", seen: true })));
    for (const [what, view] of [["trash", "trash"], ["restore", "archive"], ["inbox", "inbox"], [{ until: new Date(Date.now() + 60_000) }, "snoozed"]] as const) {
      await team.mail.fileAll(james, ids, what);
      expect((await list(view)).filter((s) => s.startsWith("Bulk"))).toHaveLength(2);
    }
    await expect(team.mail.fileAll(james, [], "flag")).rejects.toThrow("Choose some");
    await expect(team.mail.fileAll(james, Array.from({ length: 201 }, (_, i) => `t${i}`), "flag")).rejects.toThrow("at most");
    await expect(team.mail.fileAll(other, ids, "trash")).rejects.toMatchObject({ code: "not_found" });
    await expect(team.mail.fileAll(lena, ids, "trash")).rejects.toThrow("access");
    await team.mail.setWritesBack(maria, desk, false);
  });

  it("keeps the layout mail came with, and the images in it", async () => {
    const image = (id: string, type: string, data: string) => `--r\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <${id}>\r\nContent-Disposition: inline; filename="${id}.png"\r\n\r\n${data}\r\n`;
    const id = await arrive("Laid out", `MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="r"\r\n`, `--r\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<table><tr><td>Grüße<img src="cid:logo@x"><img src="cid:fake@x"><img src="https://t.x/p.gif"></td></tr></table><script>1</script>\r\n${image("logo@x", "image/png", PNG)}${image("fake@x", "image/png", Buffer.from("<svg onload=1>").toString("base64"))}--r--\r\n`);
    const [m] = (await team.mail.thread(james, id)).messages;
    expect(m!.original).toMatchObject({ rich: true, remote: true });
    expect(m!.text).toContain("Grüße");
    expect(m).not.toHaveProperty("html");
    const html = await team.mail.original(james, m!.id, { images: false });
    expect(html).toContain("Grüße");
    expect([...html.matchAll(/<img[^>]*src="([^"]{0,30})/g)].map((x) => x[1])).toEqual([`data:image/png;base64,${PNG}`.slice(0, 30)]);
    expect(html).not.toContain("<script");
    await expect(team.mail.original(other, m!.id, { images: false })).rejects.toMatchObject({ code: "not_found" });
    const plain = (await team.mail.thread(james, await arrive("Plain"))).messages[0]!;
    expect(plain.original).toBeNull();
    await expect(team.mail.original(james, plain.id, { images: false })).rejects.toMatchObject({ code: "not_found" });
  });
});
