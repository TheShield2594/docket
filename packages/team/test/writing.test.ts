import { afterAll, describe, expect, it } from "vitest";
import { simpleParser } from "mailparser";
import { MailProblem, type MailTransport } from "../src/server";
import { answerTo } from "../src/server/mail";
import { setup, type Setup } from "./helpers";

/** Stands in for a mail account. */
const inbox: string[] = [];
const sent: { envelope: { from: string; to: string[] }; raw: Buffer }[] = [];
const transport: MailTransport = {
  look: async () => {},
  change: async (_c, _a, changes) => changes.map(() => null),
  verify: async () => {},
  async receive(_c, _a, cursor, each) {
    for (const [i, raw] of inbox.entries()) if (i + 1 > cursor.lastUid) await each({ uid: i + 1, source: raw === "huge" ? null : Buffer.from(raw), envelope: { from: "big@x.org", subject: "Huge", messageId: "", date: new Date() } }, "1");
  },
  async send(_c, _a, envelope, raw) {
    if (envelope.to.includes("refused@x.org")) throw new MailProblem("Refused.", true);
    sent.push({ envelope, raw });
  },
};
const eml = (headers: Record<string, string>, body: string) => `${Object.entries({ From: "Ada <ada@x.org>", To: "desk@example.test", Date: "Tue, 22 Dec 2026 10:00:00 +0000", "Content-Type": "text/plain; charset=utf-8", ...headers }).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n${body}`;
const server = { user: "desk", password: "p", imap: { host: "mail.test", port: 993, secure: true }, smtp: { host: "mail.test", port: 465, secure: true } };

const h = (await setup(transport)) as Setup;

it("answers where the sender asked, unless that's us or no address", () => {
  const from = { name: "Form", address: "noreply@x.org" };
  const desk = { name: "", address: "desk@example.test" };
  const person = { name: "Bo", address: "bo@y.org" };
  expect(answerTo({ from, replyTo: [] }, desk.address)).toEqual([from]);
  expect(answerTo({ from, replyTo: [person, person] }, desk.address)).toEqual([person]);
  expect(answerTo({ from, replyTo: [desk] }, desk.address)).toEqual([from]);
  expect(answerTo({ from, replyTo: [{ name: "", address: "nope" }] }, desk.address)).toEqual([from]);
});

describe.skipIf(!h)("writing mail", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  let desk = "";
  let n = 0;
  const key = (id = `mdr_${++n}_test`, seen?: string) => ({ id, rev: `rev_${++n}_test`, seen });
  const arrive = async (raw: string) => {
    inbox.push(raw);
    await team.mail.check(maria);
  };
  const threadCalled = async (subject: string) => (await team.mail.threads(maria)).find((t) => t.subject === subject)!;
  const last = async () => ({ envelope: sent.at(-1)!.envelope, raw: sent.at(-1)!.raw.toString(), mail: await simpleParser(sent.at(-1)!.raw) });
  const files = async (id: string) => (await h.pool.query("select draft_id, message_id, storage_key from team_mail_attachments where id = $1", [id])).rows[0];

  it("keeps where a sender wants answers", async () => {
    desk = await team.mail.addMailbox(maria, { name: "Desk", address: "desk@example.test", shared: true, server });
    await arrive(eml({ "Message-ID": "<1@x.org>", Subject: "Form", "Reply-To": '"Bo" <BO@y.org>, al@y.org' }, "Hello"));
    const [m] = (await team.mail.thread(maria, (await threadCalled("Form")).id)).messages;
    expect(m!.replyTo).toEqual([{ name: "Bo", address: "bo@y.org" }, { name: "", address: "al@y.org" }]);
  });

  describe("bcc", () => {
    it("sends to them without telling the others", async () => {
      const m = await team.mail.compose(james, { mailboxId: desk, to: "ada@x.org", cc: "cy@x.org", bcc: "Secret <hidden@z.org>", subject: "Quiet", text: "x" });
      await team.mail.deliver();
      const { envelope, raw } = await last();
      expect(envelope.to).toEqual(["ada@x.org", "cy@x.org", "hidden@z.org"]);
      expect(raw).not.toMatch(/hidden|bcc/i);
      // Those who share the mailbox see who it went to.
      expect((await team.mail.thread(maria, m.threadId)).messages[0]!.bcc).toEqual([{ name: "Secret", address: "hidden@z.org" }]);
    });

    it("can be the only ones", async () => {
      await team.mail.compose(james, { mailboxId: desk, to: "", bcc: "hidden@z.org", subject: "All of you", text: "x" });
      await team.mail.deliver();
      expect((await last()).envelope.to).toEqual(["hidden@z.org"]);
      expect((await last()).raw).not.toContain("hidden");
      await expect(team.mail.compose(james, { mailboxId: desk, to: " ", bcc: "", subject: "x", text: "x" })).rejects.toThrow("Say who it's to");
      await expect(team.mail.compose(james, { mailboxId: desk, to: "a@b.co", bcc: "nope", subject: "x", text: "x" })).rejects.toThrow("Bcc");
    });

    it("isn't shown in another internal mailbox, or to people a conversation is shared with", async () => {
      const own = await team.mail.addMailbox(james, { name: "James", address: "james@example.test", shared: false });
      await team.mail.addMailbox(maria, { name: "Maria", address: "maria@example.test", shared: false });
      const m = await team.mail.compose(james, { mailboxId: own, to: "maria@example.test", bcc: "james@example.test", subject: "Inside", text: "x" });
      await team.mail.deliver();
      const got = await threadCalled("Inside");
      const [theirs] = (await team.mail.thread(maria, got.id)).messages;
      expect(theirs).toMatchObject({ bcc: [], replyTo: [] });
      const channel = await team.chat.createChannel(james, { name: "readers", memberIds: [maria.user.id] });
      await team.shares.share(james, { kind: "thread", id: m.threadId }, channel.id);
      expect((await team.mail.thread(james, m.threadId)).messages[0]!.bcc).toHaveLength(1);
      expect((await team.mail.thread(maria, m.threadId)).messages[0]!.bcc).toEqual([]);
      // Reading it isn't being able to pass it on.
      await expect(team.mail.forward(maria, m.id)).rejects.toMatchObject({ code: "not_found" });
    });
  });

  describe("drafts", () => {
    const write = (over: object = {}) => ({ mailboxId: desk, to: "half an addr", subject: "Plans", text: "So far", ...over });

    it("keeps what's written, for its writer only, in a shared mailbox too", async () => {
      const k = key();
      await team.mail.saveDraft(james, k, write({ bcc: "x" }));
      await team.mail.saveDraft(james, k, write({ text: "Further", bcc: "x" }));
      expect(await team.mail.drafts(james)).toMatchObject([{ id: k.id, to: "half an addr", bcc: "x", text: "Further", mailboxName: "Desk" }]);
      expect(await team.mail.drafts(james, { q: "FURTH" })).toHaveLength(1);
      expect(await team.mail.drafts(james, { q: "nothing" })).toEqual([]);
      for (const s of [maria, lena, other]) {
        expect(await team.mail.drafts(s)).toEqual([]);
        expect(await team.mail.draft(s, { id: k.id })).toBeNull();
      }
      await expect(team.mail.saveDraft(maria, { ...k, seen: k.rev }, write({ text: "Mine now" }))).rejects.toMatchObject({ code: "conflict" });
      await team.mail.discardDraft(maria, k);
      await expect(team.mail.saveDraft(lena, key(), write())).rejects.toThrow("access");
      await expect(team.mail.saveDraft(other, key(), write())).rejects.toMatchObject({ code: "not_found" });
      expect((await team.mail.draft(james, { id: k.id }))!.text).toBe("Further");
      expect((await team.search(james, "Further")).filter((r) => r.kind === "thread")).toEqual([]);
      await team.mail.discardDraft(james, k);
      expect(await team.mail.drafts(james)).toEqual([]);
    });

    it("doesn't let an older window overwrite a newer one", async () => {
      const first = key();
      await team.mail.saveDraft(james, first, write());
      const a = key(first.id, first.rev);
      const b = key(first.id, first.rev);
      await team.mail.saveDraft(james, a, write({ text: "From a" }));
      await expect(team.mail.saveDraft(james, b, write({ text: "From b" }))).rejects.toMatchObject({ code: "conflict" });
      // The same save again, as when its answer got lost, is fine.
      await team.mail.saveDraft(james, a, write({ text: "From a" }));
      // Sending from the older one leaves what's newer.
      await team.mail.compose(james, { ...write({ to: "ada@x.org" }), draft: b });
      expect((await team.mail.draft(james, { id: first.id }))!.text).toBe("From a");
      await team.mail.compose(james, { ...write({ to: "ada@x.org" }), draft: a });
      expect(await team.mail.draft(james, { id: first.id })).toBeNull();
    });

    it("leaves a newer version and its files alone, whatever an older window does", async () => {
      const file = (await team.mail.attach(james, "plan.txt", Buffer.from("plan"))).id;
      const first = key();
      await team.mail.saveDraft(james, first, write({ attachments: [file] }));
      const [older, newer] = [key(first.id, first.rev), key(first.id, first.rev)];
      await team.mail.saveDraft(james, newer, write({ text: "Newer", attachments: [file] }));
      const whole = async () => expect(await team.mail.draft(james, { id: first.id })).toMatchObject({ text: "Newer", attachments: [{ id: file }] });
      await expect(team.mail.discardDraft(james, older)).rejects.toMatchObject({ code: "conflict" });
      await whole();
      await team.mail.detach(james, [file]);
      await whole();
      await expect(team.mail.compose(james, { ...write({ to: "ada@x.org", attachments: [file] }), draft: older })).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("plan.txt") });
      await whole();
      await team.mail.compose(james, { ...write({ to: "ada@x.org", attachments: [file] }), draft: newer });
      expect(await team.mail.draft(james, { id: first.id })).toBeNull();
      await team.mail.discardDraft(james, newer);
    });

    it("goes when it's emptied, and is never made empty", async () => {
      const k = key();
      const nothing = write({ to: "", subject: " ", text: "" });
      await team.mail.saveDraft(james, k, nothing);
      expect(await team.mail.drafts(james)).toEqual([]);
      await team.mail.saveDraft(james, k, write());
      await team.mail.saveDraft(james, k, nothing);
      expect(await team.mail.drafts(james)).toEqual([]);
    });

    it("keeps one answer for each person in a conversation, and stays if it can't be sent", async () => {
      const t = await threadCalled("Form");
      const k = key();
      const mine = { mailboxId: desk, threadId: t.id, to: "bo@y.org", subject: "", text: "" };
      await team.mail.saveDraft(james, k, mine);
      expect(await team.mail.draft(james, { threadId: t.id })).toBeNull();
      await team.mail.saveDraft(james, k, { ...mine, text: "Hi Bo" });
      await team.mail.saveDraft(maria, key(), { ...mine, text: "Hi from Maria" });
      await expect(team.mail.saveDraft(james, key(), { ...mine, text: "Another" })).rejects.toMatchObject({ code: "conflict" });
      expect((await team.mail.thread(lena, t.id)).messages).toHaveLength(1);
      await expect(team.mail.compose(james, { ...mine, to: "nope", text: "Hi Bo", draft: k })).rejects.toThrow("isn't an email address");
      expect((await team.mail.draft(james, { threadId: t.id }))!.text).toBe("Hi Bo");
      await team.mail.compose(james, { ...mine, text: "Hi Bo", draft: k });
      expect(await team.mail.draft(james, { threadId: t.id })).toBeNull();
      expect((await team.mail.draft(maria, { threadId: t.id }))!.text).toBe("Hi from Maria");
    });

    it("keeps its files for as long as it's there, and sends them", async () => {
      const add = async (name: string) => (await team.mail.attach(james, name, Buffer.from(name))).id;
      const [a, b] = [await add("a.txt"), await add("b.txt")];
      const k = key();
      await team.mail.saveDraft(james, k, write({ attachments: [a, b] }));
      await h.pool.query("update team_mail_attachments set created_at = now() - interval '9 days' where id = any($1)", [[a, b]]);
      await team.mail.tidy();
      expect((await team.mail.draft(james, { id: k.id }))!.attachments.map((f) => f.name)).toEqual(["a.txt", "b.txt"]);
      // On one draft, a file can't be on another, or someone else's.
      await expect(team.mail.saveDraft(james, key(), write({ attachments: [a] }))).rejects.toThrow("isn't there any more");
      await expect(team.mail.saveDraft(maria, key(), write({ attachments: [a] }))).rejects.toThrow("isn't there any more");
      await team.mail.saveDraft(james, k, write({ attachments: [a] }));
      const { storage_key } = await files(b);
      await team.mail.tidy();
      expect(await files(b)).toBeUndefined();
      expect(await h.storage.getObject(storage_key)).toBeNull();
      const m = await team.mail.compose(james, { ...write({ to: "ada@x.org", attachments: [a] }), draft: k });
      expect(await files(a)).toMatchObject({ draft_id: null, message_id: m.id });

      const c = await add("c.txt");
      const gone = key();
      await team.mail.saveDraft(james, gone, write({ attachments: [c] }));
      await team.mail.discardDraft(james, gone);
      expect(await files(c)).toBeUndefined();
    });
  });

  describe("forwarding", () => {
    it("quotes the message, brings its files, and leaves the original alone", async () => {
      const mixed = `--b\r\nContent-Type: text/plain\r\n\r\nThe details.\r\n--b\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename="a.csv"\r\n\r\n1,2\r\n--b--\r\n`;
      await arrive(eml({ "Message-ID": "<2@x.org>", Subject: "Invoice", Cc: "cy@x.org", "Content-Type": 'multipart/mixed; boundary="b"' }, mixed));
      const t = await threadCalled("Invoice");
      const [m] = (await team.mail.thread(maria, t.id)).messages;
      const ids = await Promise.all([team.mail.forward(james, m!.id), team.mail.forward(james, m!.id)]);
      expect(ids[0]).toBe(ids[1]);
      const d = (await team.mail.draft(james, { id: ids[0]! }))!;
      expect(d).toMatchObject({ subject: "Fwd: Invoice", to: "", threadId: null, mailboxId: desk });
      expect(d.text).toContain("From: Ada <ada@x.org>\nDate: Tue, 22 Dec 2026 10:00:00 GMT\nSubject: Invoice\nTo: desk@example.test\nCc: cy@x.org\n\nThe details.");
      expect(d.attachments.map((a) => a.name)).toEqual(["a.csv"]);
      await team.mail.compose(james, { mailboxId: desk, to: "eve@z.org", subject: d.subject, text: `See below.${d.text}`, attachments: d.attachments.map((a) => a.id), draft: key(d.id, d.rev) });
      await team.mail.deliver();
      const { mail, envelope } = await last();
      expect(envelope.to).toEqual(["eve@z.org"]);
      expect(mail.subject).toBe("Fwd: Invoice");
      expect(mail.text).toContain("See below.\n\n---------- Forwarded message");
      expect(mail.attachments.map((a) => [a.filename, a.content.toString().trim()])).toEqual([["a.csv", "1,2"]]);
      expect(await team.mail.draft(james, { id: d.id })).toBeNull();
      expect((await team.mail.thread(maria, t.id)).messages).toMatchObject([{ attachments: [{ name: "a.csv" }] }]);
      // Done with, so forwarding it again starts afresh.
      expect(await team.mail.forward(james, m!.id)).not.toBe(d.id);
    });

    it("doesn't pass on who had a blind copy", async () => {
      const m = await team.mail.compose(james, { mailboxId: desk, to: "ada@x.org", bcc: "hidden@z.org", subject: "FWD: Old", text: "x" });
      const d = (await team.mail.draft(james, { id: await team.mail.forward(james, m.id) }))!;
      expect(d.subject).toBe("FWD: Old");
      expect(JSON.stringify([d.text, d.to, d.cc, d.bcc])).not.toContain("hidden");
    });

    it("refuses what isn't here in full, or isn't theirs", async () => {
      await arrive("huge");
      const [m] = (await team.mail.thread(maria, (await threadCalled("Huge")).id)).messages;
      await expect(team.mail.forward(james, m!.id)).rejects.toThrow("Forward it from your mail account");
      await expect(team.mail.forward(lena, m!.id)).rejects.toThrow("access");
      await expect(team.mail.forward(other, m!.id)).rejects.toMatchObject({ code: "not_found" });
    });

    it("cuts a very long message short, and says so", async () => {
      await arrive(eml({ "Message-ID": "<long@x.org>", Subject: "Long" }, "word ".repeat(60_000)));
      const [m] = (await team.mail.thread(maria, (await threadCalled("Long")).id)).messages;
      const d = (await team.mail.draft(james, { id: await team.mail.forward(james, m!.id) }))!;
      expect(d.text).toContain("left out because it's too long");
      await team.mail.compose(james, { mailboxId: desk, to: "a@b.co", subject: d.subject, text: d.text });
    });
  });

  it("removes a mailbox's drafts with it, and then their files", async () => {
    const { id } = await team.mail.attach(james, "z.txt", Buffer.from("z"));
    const k = key();
    await team.mail.saveDraft(james, k, { mailboxId: desk, to: "", subject: "z", text: "", attachments: [id] });
    await team.mail.removeMailbox(maria, desk);
    expect(await team.mail.draft(james, { id: k.id })).toBeNull();
    await h.pool.query("update team_mail_attachments set created_at = now() - interval '2 days' where id = $1", [id]);
    await team.mail.tidy();
    expect(await files(id)).toBeUndefined();
  });
});
