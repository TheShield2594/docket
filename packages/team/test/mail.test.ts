import { afterAll, describe, expect, it } from "vitest";
import { simpleParser } from "mailparser";
import { SMTPServer } from "smtp-server";
import { createMailTransport, createSecretBox, MailProblem, type MailTransport } from "../src/server";
import { parseAddresses } from "../src/server/mail";
import type { FetchedMail } from "../src/server/mail/transport";
import { setup, type Setup } from "./helpers";

const server = { user: "desk", password: "hunter2-secret", imap: { host: "mail.test", port: 993, secure: true }, smtp: { host: "mail.test", port: 465, secure: true } };

/** Stands in for a mail account. */
const account = { inbox: [] as string[], validity: "1", sent: [] as { envelope: { from: string; to: string[] }; raw: Buffer }[], fail: null as MailProblem | null };
const transport: MailTransport = {
  verify: async (_c, auth) => {
    if (!("password" in auth) || auth.password !== server.password) throw new MailProblem("Wrong password.", true);
  },
  async receive(_c, auth, cursor, each) {
    expect(auth).toEqual({ password: server.password });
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
  const sealed = box.seal("pw", "mbx_1");
  expect(sealed).not.toContain("pw");
  expect(box.open(sealed, "mbx_1")).toBe("pw");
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
    expect((await team.mail.withAddress(lena, "ADA@x.org")).length).toBe(2);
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

  it("removes a mailbox with its mail and files", async () => {
    await team.mail.removeMailbox(maria, desk);
    const { rows } = await h.pool.query("select (select count(*) from team_mail_messages where mailbox_id = $1)::int m, (select count(*) from team_mail_attachments)::int a", [desk]);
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
