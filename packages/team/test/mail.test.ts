import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:net";
import { afterAll, describe, expect, it, vi } from "vitest";
import { simpleParser } from "mailparser";
import { SMTPServer } from "smtp-server";
import { createMailTransport, createSecretBox, MailProblem, type MailTransport } from "../src/server";
import { parseAddresses } from "../src/server/mail";
import type { FetchedMail } from "../src/server/mail/transport";
import { setup, type Setup } from "./helpers";

const server = { user: "desk", password: "hunter2-secret", imap: { host: "mail.test", port: 993, secure: true }, smtp: { host: "mail.test", port: 465, secure: true } };

/** Stands in for a mail account. */
const account = { inbox: [] as string[], validity: "1", sent: [] as { envelope: { from: string; to: string[] }; raw: Buffer }[], fail: null as MailProblem | null, away: null as MailProblem | null, checks: 0, during: null as (() => Promise<unknown>) | null };
const transport: MailTransport = {
  look: async () => {},
  change: async (_c, _a, changes) => changes.map(() => null),
  verify: async (_c, auth) => {
    if (!("password" in auth) || auth.password !== server.password) throw new MailProblem("Wrong password.", true);
  },
  async receive(_c, auth, cursor, each) {
    expect(auth).toEqual({ password: server.password });
    account.checks++;
    if (account.away) throw account.away;
    await account.during?.();
    const last = cursor.uidValidity === account.validity ? cursor.lastUid : 0;
    for (const [i, raw] of account.inbox.entries()) {
      const m: FetchedMail = { uid: i + 1, source: Buffer.from(raw), envelope: { from: "", subject: "", messageId: "", date: new Date() } };
      if (m.uid > last) await each(m, account.validity);
    }
  },
  async send(_c, _p, envelope, raw) {
    if (account.fail) throw account.fail;
    account.sent.push({ envelope, raw });
  },
};
const eml = (headers: Record<string, string>, body: string, type = "text/plain; charset=utf-8") =>
  `${Object.entries({ From: "Ada Lovelace <ada@x.org>", To: "desk@example.test", Date: "Tue, 22 Dec 2026 10:00:00 +0000", "Content-Type": type, ...headers }).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n${body}`;

const h = (await setup(transport)) as Setup;

it("parses address lists", () => {
  expect(parseAddresses('"Smith, Bo" <BO@x.org>, al@y.org;', "To")).toEqual([
    { name: "Smith, Bo", address: "bo@x.org" },
    { name: "", address: "al@y.org" },
  ]);
  expect(() => parseAddresses("nope", "To")).toThrow("isn't an email address");
  expect(() => parseAddresses("a@x.org\r\nBcc: b@y.org", "To")).toThrow();
});

it("seals passwords to one mailbox", () => {
  const box = createSecretBox("k".repeat(32));
  const sealed = box.seal("correct horse battery", "mbx_1");
  expect(sealed).not.toContain("correct horse battery");
  expect(box.open(sealed, "mbx_1")).toBe("correct horse battery");
  expect(() => box.open(sealed, "mbx_2")).toThrow();
  expect(() => createSecretBox("z".repeat(32)).open(sealed, "mbx_1")).toThrow();
});

describe.skipIf(!h)("mail", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  let desk = "";

  it("connects a shared mailbox only after signing in, and keeps the password sealed", async () => {
    const input = { name: "Front desk", address: "desk@example.test", shared: true };
    await expect(team.mail.addMailbox(james, { ...input, server })).rejects.toThrow("access");
    await expect(team.mail.addMailbox(maria, { ...input, server: { ...server, password: "no" } })).rejects.toThrow("Wrong password");
    desk = await team.mail.addMailbox(maria, { ...input, server });
    const { rows } = await h.pool.query("select row_to_json(m)::text j from team_mailboxes m");
    expect(rows[0].j).not.toContain(server.password);
    expect(JSON.stringify(await team.mail.mailboxes(maria))).not.toContain("secret");
    expect(await team.mail.mailboxes(other)).toEqual([]);
  });

  it("brings in old mail quietly, then threads replies and tells the assignee", async () => {
    account.inbox.push(eml({ "Message-ID": "<1@x.org>", Subject: "Boiler broken" }, "It is cold.\0"));
    await team.mail.check(maria);
    const [t] = await team.mail.threads(james);
    expect(t).toMatchObject({ subject: "Boiler broken", unread: true, people: ["Ada Lovelace"], count: 1 });
    await team.mail.assign(maria, t!.id, james.user.id);
    await team.mail.setArchived(james, t!.id, true);
    expect(await team.mail.threads(james)).toEqual([]);

    account.inbox.push(eml({ "Message-ID": "<2@x.org>", "In-Reply-To": "<1@x.org>", Subject: "Re: Boiler broken" }, "Still cold."));
    account.inbox.push(eml({ "Message-ID": "<3@x.org>", Subject: "Boiler broken" }, "A different one."));
    await team.mail.check(maria);
    expect(await team.mail.threads(james)).toHaveLength(2);
    expect((await team.mail.thread(james, t!.id)).messages.map((m) => m.text.trim())).toEqual(["It is cold.", "Still cold."]);
    expect((await team.inbox.list(james)).map((n) => [n.type, n.excerpt])).toContainEqual(["mail", "Ada Lovelace: Still cold."]);
    expect((await team.mail.withPeople(lena, { addresses: ["ADA@x.org"] })).length).toBe(2);
  });

  it("doesn't duplicate mail when the server renumbers it", async () => {
    account.validity = "2";
    await team.mail.check(maria);
    expect((await team.mail.threads(maria)).map((t) => t.count).sort()).toEqual([1, 2]);
  });

  it("keeps HTML mail as text and stores its attachments privately", async () => {
    const mixed = `--b\r\nContent-Type: text/html\r\n\r\n<p>Hello <b>there</b></p><img src="https://track.test/p.gif"><script>alert(1)</script>\r\n--b\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename="../a.csv"\r\n\r\n1,2\r\n--b--\r\n`;
    account.inbox.push(eml({ "Message-ID": "<4@x.org>", Subject: "Html" }, mixed, 'multipart/mixed; boundary="b"'));
    await team.mail.check(maria);
    const t = (await team.mail.threads(maria)).find((x) => x.subject === "Html")!;
    const [m] = (await team.mail.thread(maria, t.id)).messages;
    expect(m!.text).toContain("Hello there");
    expect(m!.text).not.toMatch(/<|alert/);
    const file = m!.attachments[0]!;
    expect(file.size).toBe(3);
    expect((await team.mail.attachment(lena, file.id)).storageKey).toMatch(/^team\/wsp_dev\/att_/);
    await expect(team.mail.attachment(other, file.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("sends a threaded reply with the original quoted", async () => {
    const t = (await team.mail.threads(maria)).find((x) => x.count === 2)!;
    await team.mail.compose(james, { mailboxId: desk, threadId: t.id, to: "Ada <ada@x.org>", subject: "", text: "Someone is coming." });
    expect(await team.mail.deliver()).toBe(1);
    const { envelope, raw } = account.sent.at(-1)!;
    expect(envelope).toEqual({ from: "desk@example.test", to: ["ada@x.org"] });
    const p = await simpleParser(raw);
    expect(p.subject).toBe("Re: Boiler broken");
    expect(p.inReplyTo).toBe("<2@x.org>");
    expect(p.references).toEqual(["<1@x.org>", "<2@x.org>"]);
    expect(p.text).toContain("Someone is coming.");
    expect(p.text).toContain("> Still cold.");
    expect((await team.mail.thread(maria, t.id)).messages.at(-1)).toMatchObject({ state: "sent", authorName: "James Reyes" });
  });

  it("retries when the server is away, gives up when refused, and never sends twice", async () => {
    const before = account.sent.length;
    const state = async (id: string) => (await h.pool.query("select state, error, attempts from team_mail_messages where id = $1", [id])).rows[0];
    account.fail = new MailProblem("Away.", false);
    const m = await team.mail.compose(maria, { mailboxId: desk, to: "a@b.co", subject: "S", text: "T" });
    await team.mail.deliver();
    expect(await state(m.id)).toEqual({ state: "queued", error: "Away.", attempts: 1 });
    account.fail = null;
    expect(await team.mail.deliver()).toBe(0);
    await h.pool.query("update team_mail_messages set next_attempt_at = now() - interval '1 second' where id = $1", [m.id]);
    await Promise.all([team.mail.deliver(), team.mail.deliver(), team.mail.deliver()]);
    expect(account.sent.length).toBe(before + 1);

    account.fail = new MailProblem("Refused.", true);
    const bad = await team.mail.compose(maria, { mailboxId: desk, to: "a@b.co", subject: "S", text: "T" });
    await team.mail.deliver();
    expect(await state(bad.id)).toMatchObject({ state: "failed", error: "Refused." });
    account.fail = null;
    await team.mail.retry(maria, bad.id);
    expect(await team.mail.deliver()).toBe(1);
  });

  it("finds mail by subject, text and sender, in the view and mailboxes being looked at", async () => {
    const found = async (q: string, view?: "inbox" | "archive" | "sent", s = maria) => (await team.mail.threads(s, { q, view })).map((t) => t.subject);
    expect(await found("OILER brok")).toHaveLength(2);
    expect(await found("still cold")).toEqual(["Boiler broken"]);
    expect(await found("ada love")).toContain("Html");
    expect(await found("da@x.o")).toContain("Html");
    // The names of the parts a sender is kept in aren't text anyone wrote.
    expect(await found("address")).toEqual([]);
    const t = (await team.mail.threads(maria, { q: "hello there" }))[0]!;
    await team.mail.setArchived(maria, t.id, true);
    expect(await found("hello there")).toEqual([]);
    expect(await found("hello there", "archive")).toEqual(["Html"]);
    expect(await found("someone is coming", "sent")).toEqual(["Boiler broken"]);
    expect(await found("boiler", "inbox", other)).toEqual([]);
    const own = await team.mail.addMailbox(maria, { name: "Own", address: "own@example.test", shared: false });
    await team.mail.compose(maria, { mailboxId: own, to: "own@example.test", subject: "Secret subject", text: "hidden words" });
    for (const q of ["secret subj", "hidden wor", "own@exam"]) {
      expect(await found(q, "sent"), q).toEqual(["Secret subject"]);
      expect(await found(q, "sent", james), q).toEqual([]);
      expect((await team.search(james, q)).filter((r) => r.kind === "thread"), q).toEqual([]);
    }
    await team.mail.removeMailbox(maria, own);
  });

  it("isn't stopped by a message it can't keep", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const long = randomBytes(6000).toString("hex");
    account.inbox.push(eml({ "Message-ID": "<odd1@x.org>", From: `<${long}@x.org>`, Subject: "Odd" }, "x"));
    account.inbox.push(eml({ "Message-ID": `<${long}@x.org>`, Subject: "Long ID" }, "x"));
    account.inbox.push(eml({ "Message-ID": "<after@x.org>", Subject: "After" }, "Fine."));
    await team.mail.check(maria);
    const subjects = (await team.mail.threads(maria, { mailboxId: desk })).map((t) => t.subject);
    expect(subjects).toContain("After");
    expect(subjects).toContain("Long ID");
    expect((await team.mail.threads(maria, { mailboxId: desk })).some((t) => t.snippet.startsWith("This message couldn't be read here"))).toBe(true);
    expect((await team.mail.mailboxes(maria)).find((b) => b.id === desk)!.lastError).toBeNull();
    log.mockRestore();
  });

  it("waits longer after each failed check, unless someone asks", async () => {
    const box = async () => (await h.pool.query("select failures, extract(epoch from next_sync_at - now())::int wait from team_mailboxes where id = $1", [desk])).rows[0];
    account.away = new MailProblem("Away.", false);
    await team.mail.receiveAll();
    await team.mail.receiveAll();
    expect((await box()).failures).toBe(1);
    await team.mail.check(maria);
    expect((await box()).failures).toBe(2);
    expect((await box()).wait).toBeGreaterThan(100);
    await h.pool.query("update team_mailboxes set next_sync_at = now(), failures = 30 where id = $1", [desk]);
    await team.mail.receiveAll();
    expect((await box()).wait).toBeLessThanOrEqual(3600);
    account.away = null;
    await team.mail.check(maria);
    expect(await box()).toEqual({ failures: 0, wait: null });
  });

  it("checks a mailbox once, however many ask at the same time", async () => {
    const before = account.checks;
    await Promise.all([team.mail.receiveAll(), team.mail.receiveAll(), team.mail.check(maria)]);
    expect(account.checks).toBe(before + 1);
  });

  it("doesn't start a second check of a mailbox that's failing", async () => {
    account.away = new MailProblem("Away.", false);
    await team.mail.check(maria);
    const before = account.checks;
    await Promise.all([team.mail.check(maria), team.mail.check(maria)]);
    expect(account.checks).toBe(before + 1);
    account.away = null;
    await team.mail.check(maria);
  });

  it("keeps hold of a mailbox during a long check, and stops if another check took over", async () => {
    const box = async () => (await h.pool.query("select held_until held, last_uid uid from team_mailboxes where id = $1", [desk])).rows[0];
    const before = await box();
    account.inbox.push(eml({ "Message-ID": "<slow@x.org>", Subject: "Slow", "Content-Disposition": 'attachment; filename="a.txt"' }, "x"));
    const put = vi.spyOn(h.storage, "putObject");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      account.during = async () => {
        const { held } = await box();
        vi.advanceTimersByTime(60_000);
        await vi.waitFor(async () => expect((await box()).held.getTime()).toBeGreaterThan(held.getTime()));
        await h.pool.query("update team_mailboxes set held_until = '2100-01-01' where id = $1", [desk]);
      };
      await team.mail.check(maria);
      // Nothing it brought is kept, and the other check still has the mailbox.
      expect(await box()).toEqual({ held: new Date("2100-01-01T00:00:00Z"), uid: before.uid });
      expect(put).toHaveBeenCalledTimes(1);
      expect(await h.storage.getObject(put.mock.calls[0]![0])).toBeNull();
      await h.pool.query("update team_mailboxes set held_until = null where id = $1", [desk]);
      account.during = async () => {
        vi.advanceTimersByTime(60_000);
      };
      await team.mail.check(maria);
      expect(await box()).toEqual({ held: null, uid: account.inbox.length });
      expect(await h.storage.getObject(put.mock.calls[1]![0])).not.toBeNull();
    } finally {
      account.during = null;
      put.mockRestore();
      vi.useRealTimers();
    }
  });

  it("finds a short conversation behind a very long one", async () => {
    const thread = (id: string) => h.pool.query("insert into team_mail_threads (id, workspace_id, mailbox_id, subject, last_at) select $1, workspace_id, id, 'Plain', now() from team_mailboxes where id = $2", [id, desk]);
    const fill = (id: string, n: number, ago: string) => h.pool.query("insert into team_mail_messages (id, thread_id, mailbox_id, message_id, sender, text, sent_at, state) select $1 || i, $1, $2, '<' || $1 || i || '>', '{\"name\":\"\",\"address\":\"a@x.org\"}', 'quokka', now() - $4::interval, 'received' from generate_series(1, $3::int) i", [id, desk, n, ago]);
    await thread("long");
    await thread("short");
    await fill("long", 1001, "1 minute");
    await fill("short", 1, "1 day");
    expect((await team.search(maria, "quokka")).map((x) => x.id).sort()).toEqual(["long", "short"]);
    // Also when there are plenty of others to show, and it was answered since with something else.
    await h.pool.query("update team_mail_threads set last_at = now() - interval '2 days' where id = 'long'");
    await h.pool.query("insert into team_mail_threads (id, workspace_id, mailbox_id, subject, last_at) select 'many' || i, workspace_id, id, 'Plain', now() - interval '1 hour' from team_mailboxes, generate_series(1, 20) i where id = $1", [desk]);
    await h.pool.query("update team_mail_messages set thread_id = 'many' || (1 + right(id, 1)::int) where thread_id = 'long'");
    expect((await team.search(maria, "quokka")).map((x) => x.id)).toContain("short");
    await h.pool.query("delete from team_mail_threads where id in ('long', 'short') or id like 'many%'");
  });

  it("delivers between local mailboxes", async () => {
    const box = await team.mail.addMailbox(james, { name: "James", address: "james@example.test", shared: false });
    await team.mail.addMailbox(lena, { name: "L", address: "l@example.test", shared: false }).then(() => expect.unreachable(), () => {});
    await team.mail.addMailbox(maria, { name: "Maria", address: "maria@example.test", shared: false });
    await team.mail.compose(james, { mailboxId: box, to: "maria@example.test", subject: "Lunch", text: "Noon?" });
    await team.mail.deliver();
    const t = (await team.mail.threads(maria)).find((x) => x.subject === "Lunch")!;
    expect((await team.inbox.list(maria)).map((n) => n.about.title)).toContain("Lunch");
    await expect(team.mail.assign(maria, t.id, james.user.id)).rejects.toThrow("personal mailbox");
    const lost = await team.mail.compose(james, { mailboxId: box, to: "nobody@example.test", subject: "x", text: "x" });
    await team.mail.deliver();
    expect((await team.mail.thread(james, lost.threadId)).messages[0]).toMatchObject({ state: "failed" });
  });

  describe("attachments", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 13, 10]);
    const csv = Buffer.from("name,sum\r\nÅsa,1\n");
    const two = async (s = james) => [(await team.mail.attach(s, "../photo.png", png)).id, (await team.mail.attach(s, "Übersicht.csv", csv)).id];
    const read = async (key: string) => {
      const parts: Buffer[] = [];
      for await (const p of (await h.storage.getObject(key))!.body) parts.push(p as Buffer);
      return Buffer.concat(parts);
    };
    const row = async (id: string) => (await h.pool.query("select * from team_mail_attachments where id = $1", [id])).rows[0];

    it("sends two files intact over SMTP, after a retry, and only once", async () => {
      const before = account.sent.length;
      account.fail = new MailProblem("Away.", false);
      const m = await team.mail.compose(james, { mailboxId: desk, to: "ada@x.org", subject: "Files", text: "Here.", attachments: await two() });
      await team.mail.deliver();
      account.fail = null;
      await h.pool.query("update team_mail_messages set next_attempt_at = now() - interval '1 second' where id = $1", [m.id]);
      await Promise.all([team.mail.deliver(), team.mail.deliver()]);
      expect(account.sent.length).toBe(before + 1);
      const p = await simpleParser(account.sent.at(-1)!.raw);
      expect(p.text).toContain("Here.");
      expect(p.attachments.map((a) => [a.filename, a.contentType])).toEqual([["photo.png", "image/png"], ["Übersicht.csv", "text/csv"]]);
      expect(p.attachments.map((a) => a.content.equals(a.filename === "photo.png" ? png : csv))).toEqual([true, true]);
      const [shown] = (await team.mail.thread(lena, m.threadId)).messages;
      expect(shown!.attachments.map((a) => a.name)).toEqual(["photo.png", "Übersicht.csv"]);
    });

    it("gives each internal mailbox its own copy, for its own people only", async () => {
      const boxes = await team.mail.mailboxes(james);
      const own = boxes.find((b) => b.address === "james@example.test")!.id;
      const m = await team.mail.compose(james, { mailboxId: own, to: "maria@example.test", subject: "Two files", text: "x", attachments: await two() });
      await team.mail.deliver();
      const t = (await team.mail.threads(maria)).find((x) => x.subject === "Two files")!;
      const got = (await team.mail.thread(maria, t.id)).messages[0]!.attachments;
      const sent = (await team.mail.thread(james, m.threadId)).messages[0]!.attachments;
      expect(got.map((a) => a.name).sort()).toEqual(["photo.png", "Übersicht.csv"].sort());
      expect(await read(got.find((a) => a.name === "photo.png")!.storageKey)).toEqual(png);
      expect(got.map((a) => a.storageKey)).not.toContain(sent[0]!.storageKey);
      await expect(team.mail.attachment(james, got[0]!.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(team.mail.attachment(maria, sent[0]!.id)).rejects.toMatchObject({ code: "not_found" });
    });

    it("keeps an upload in the workspace it was made in", async () => {
      const [id] = await two();
      const key = (await row(id!)).storage_key as string;
      await h.pool.query("update team_mail_attachments set storage_key = $2 where id = $1", [id, `team/wsp_other/${id}`]);
      await expect(team.mail.compose(james, { mailboxId: desk, to: "ada@x.org", subject: "Elsewhere", text: "x", attachments: [id!] })).rejects.toThrow("isn't there any more");
      await team.mail.detach(james, [id!]);
      expect(await row(id!)).toBeDefined();
      await h.pool.query("update team_mail_attachments set storage_key = $2 where id = $1", [id, key]);
      await team.mail.detach(james, [id!]);
      expect(await row(id!)).toBeUndefined();
    });

    it("keeps an unsent upload to whoever added it", async () => {
      const [id] = await two();
      await expect(team.mail.attachment(james, id!)).rejects.toMatchObject({ code: "not_found" });
      const compose = (s: typeof maria) => team.mail.compose(s, { mailboxId: desk, to: "ada@x.org", subject: "Mine", text: "x", attachments: [id!] });
      await expect(compose(maria)).rejects.toThrow("isn't there any more");
      expect((await team.mail.threads(maria, { view: "sent" })).some((t) => t.subject === "Mine")).toBe(false);
      await team.mail.detach(maria, [id!]);
      expect(await row(id!)).toBeDefined();
      await compose(james);
      // Used already, so it can't go out with another, or be taken back.
      await expect(compose(james)).rejects.toThrow("isn't there any more");
      await team.mail.detach(james, [id!]);
      expect((await row(id!)).message_id).not.toBeNull();
      await expect(team.mail.attach(lena, "a.txt", csv)).rejects.toThrow("access");
    });

    it("limits the files together as well as each one", async () => {
      const big = Buffer.alloc(13_000_000, 1);
      const ids = [(await team.mail.attach(james, "a.bin", big)).id, (await team.mail.attach(james, "b.bin", big)).id];
      await expect(team.mail.compose(james, { mailboxId: desk, to: "ada@x.org", subject: "S", text: "x", attachments: ids })).rejects.toThrow("too big to send together");
      await expect(team.mail.attach(james, "c.bin", Buffer.alloc(25_000_001))).rejects.toThrow("too big");
      await expect(team.mail.attach(james, "d.bin", Buffer.alloc(0))).rejects.toThrow("empty");
      const { storage_key } = await row(ids[0]!);
      await team.mail.detach(james, ids);
      expect(await row(ids[0]!)).toBeUndefined();
      expect(await h.storage.getObject(storage_key)).toBeNull();
    });

    it("removes uploads that were never sent, after a day", async () => {
      const [old, fresh] = await two();
      await h.pool.query("update team_mail_attachments set created_at = now() - interval '25 hours' where id = $1 or message_id is not null", [old]);
      const { rows: sent } = await h.pool.query("select count(*)::int n from team_mail_attachments where message_id is not null");
      const { storage_key } = await row(old!);
      await team.mail.tidy();
      expect(await row(old!)).toBeUndefined();
      expect(await h.storage.getObject(storage_key)).toBeNull();
      expect(await row(fresh!)).toBeDefined();
      expect((await h.pool.query("select count(*)::int n from team_mail_attachments where message_id is not null")).rows).toEqual(sent);
      await team.mail.detach(james, [fresh!]);
    });

    it("doesn't send a message without a file it should have", async () => {
      await team.mail.deliver();
      const [id] = await two();
      const m = await team.mail.compose(james, { mailboxId: desk, to: "ada@x.org", subject: "Lost", text: "x", attachments: [id!] });
      await h.storage.deleteObject((await row(id!)).storage_key);
      const before = account.sent.length;
      await team.mail.deliver();
      expect(account.sent.length).toBe(before);
      expect((await team.mail.thread(james, m.threadId)).messages[0]).toMatchObject({ state: "failed", error: expect.stringContaining("missing from storage") });
    });
  });

  it("removes a mailbox with its mail and files", async () => {
    await team.mail.removeMailbox(maria, desk);
    const { rows } = await h.pool.query("select (select count(*) from team_mail_messages where mailbox_id = $1)::int m, (select count(*) from team_mail_attachments where message_id not in (select id from team_mail_messages))::int a", [desk]);
    expect(rows[0]).toEqual({ m: 0, a: 0 });
  });
});

it("speaks SMTP to a real server", async () => {
  let got = "";
  const smtp = new SMTPServer({
    authOptional: false,
    allowInsecureAuth: true,
    onAuth: (a, _s, cb) => (a.password === "right" ? cb(null, { user: a.username }) : cb(new Error("no"))),
    onRcptTo: (a, _s, cb) => cb(a.address.startsWith("bad") ? Object.assign(new Error("No such user"), { responseCode: 550 }) : null),
    onData: (stream, _s, cb) => void stream.on("data", (d: Buffer) => (got += d.toString())).on("end", () => cb()),
    logger: false,
  });
  smtp.on("error", () => {});
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  const port = (smtp.server.address() as { port: number }).port;
  const config = { user: "u", smtp: { host: "127.0.0.1", port, secure: false }, imap: { host: "127.0.0.1", port: 1, secure: false } };
  const t = createMailTransport({ insecure: true });
  await t.send(config, { password: "right" }, { from: "a@x.org", to: ["b@y.org"] }, Buffer.from("Subject: hi\r\n\r\nbody\r\n"));
  expect(got).toContain("body");
  await expect(t.send(config, { password: "wrong" }, { from: "a@x.org", to: ["b@y.org"] }, Buffer.from("x"))).rejects.toMatchObject({ permanent: true });
  await expect(t.send(config, { password: "right" }, { from: "a@x.org", to: ["bad@y.org"] }, Buffer.from("x"))).rejects.toMatchObject({ permanent: true });
  await expect(t.verify(config, { password: "right" })).rejects.toMatchObject({ permanent: false });
  await new Promise<void>((r) => smtp.close(() => r()));
});

describe("refusals", () => {
  const listen = (server: Server) => new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as { port: number }).port)));
  const at = (port: number) => ({ host: "127.0.0.1", port, secure: false });
  const t = createMailTransport({ insecure: true });

  async function smtpSays(code: number, message: string) {
    const smtp = new SMTPServer({ allowInsecureAuth: true, logger: false, onAuth: (_a, _s, cb) => cb(Object.assign(new Error(message), { responseCode: code })) });
    smtp.on("error", () => {});
    const port = await listen(smtp.server as Server);
    const problem = await t.send({ user: "u", smtp: at(port), imap: at(1) }, { password: "x" }, { from: "a@x.org", to: ["b@y.org"] }, Buffer.from("x")).catch((e: unknown) => e);
    await new Promise<void>((r) => smtp.close(() => r()));
    return problem;
  }
  async function imapSays(answer: string) {
    const imap = createServer((c) => {
      c.on("error", () => {});
      c.write("* OK ready\r\n");
      c.on("data", (d) => {
        for (const line of d.toString().split("\r\n").slice(0, -1)) {
          const [tag, cmd] = line.split(" ");
          if (cmd === "CAPABILITY") c.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK\r\n`);
          else c.write(`${tag} ${cmd === "LOGIN" ? answer : "OK"}\r\n`);
        }
      });
    });
    const port = await listen(imap);
    const problem = await t.receive({ user: "u", smtp: at(1), imap: at(port) }, { password: "x" }, { uidValidity: null, lastUid: 0 }, async () => {}).catch((e: unknown) => e);
    imap.close();
    return problem;
  }

  // Answers as Gmail, Microsoft and Dovecot give them.
  it("tries again when a provider turns a sign-in away for now", async () => {
    expect(await smtpSays(454, "4.7.0 Too many login attempts, please try again later.")).toMatchObject({ permanent: false, refused: false });
    expect(await smtpSays(432, "4.3.2 Concurrent connections limit exceeded.")).toMatchObject({ permanent: false, refused: false });
    expect(await imapSays("NO [ALERT] Too many simultaneous connections. (Failure)")).toMatchObject({ permanent: false, refused: false });
    expect(await imapSays("NO [UNAVAILABLE] Temporary authentication failure.")).toMatchObject({ permanent: false, refused: false });
  });
  it("gives up when the sign-in is wrong, and says when it takes an app password", async () => {
    expect(await smtpSays(535, "5.7.8 Username and Password not accepted.")).toMatchObject({ permanent: true, refused: true });
    expect(await imapSays("NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)")).toMatchObject({ permanent: true, refused: true });
    expect(await smtpSays(534, "5.7.9 Application-specific password required.")).toMatchObject({ permanent: true, message: expect.stringContaining("app password") });
    expect(await imapSays("NO [ALERT] Application-specific password required (Failure)")).toMatchObject({ permanent: true, message: expect.stringContaining("app password") });
  });
});
