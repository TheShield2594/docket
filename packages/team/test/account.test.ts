/**
 * Checks a real mail account from end to end. Skipped unless one is given; how to
 * run it is in docs/mail-providers.md. Use a test account: it sends mail to itself
 * and leaves it there.
 */
import { randomBytes } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMailTransport, type FolderCopy, type FolderState } from "../src/server";
import { setup, type Setup } from "./helpers";

const env = process.env;
const given = env.MAIL_CHECK_USER && env.MAIL_CHECK_PASSWORD && env.MAIL_CHECK_IMAP && env.MAIL_CHECK_SMTP;
const at = (value: string, direct: number) => {
  const [host, port] = value.split(":");
  return { host: host!, port: Number(port ?? direct), secure: Number(port ?? direct) === direct };
};

describe.skipIf(!given)("a real mail account", { timeout: 180_000 }, () => {
  const user = env.MAIL_CHECK_USER ?? "";
  const password = env.MAIL_CHECK_PASSWORD ?? "";
  const address = (env.MAIL_CHECK_ADDRESS ?? user).toLowerCase();
  const config = { user, imap: at(env.MAIL_CHECK_IMAP ?? "", 993), smtp: at(env.MAIL_CHECK_SMTP ?? "", 465) };
  const tag = `check-${randomBytes(4).toString("hex")}`;
  const id = (n: string) => `<${tag}-${n}@${address.split("@")[1]}>`;
  const transport = createMailTransport();
  const send = (n: string, headers: string, body: Buffer | string) =>
    transport.send(config, { password }, { from: address, to: [address] }, Buffer.concat([Buffer.from(`From: Check <${address}>\r\nTo: ${address}\r\nMessage-ID: ${id(n)}\r\nDate: ${new Date().toUTCString()}\r\nMIME-Version: 1.0\r\n${headers}\r\n\r\n`), Buffer.from(body as string)]));

  let h: Setup;
  let box = "";
  beforeAll(async () => void (h = (await setup(transport))!));
  afterAll(() => h?.drop());

  /** Looks at the account directly, as another mail program would. */
  async function look<T>(run: (c: ImapFlow) => Promise<T>): Promise<T> {
    const c = new ImapFlow({ ...config.imap, auth: { user, pass: password }, logger: false, ...(config.imap.secure ? {} : { doSTARTTLS: true }) });
    await c.connect();
    try {
      return await run(c);
    } finally {
      await c.logout();
    }
  }
  const find = (folder: string, messageId: string) =>
    look(async (c) => {
      const lock = await c.getMailboxLock(folder, { readOnly: true });
      try {
        const uids = (await c.search({ header: { "message-id": messageId } }, { uid: true })) || [];
        return await Promise.all(uids.map(async (u) => c.fetchOne(String(u), { flags: true, source: true }, { uid: true })));
      } finally {
        lock.release();
      }
    });
  async function arrived(messageId: string) {
    for (let i = 0; i < 40; i++) {
      const [m] = await find("INBOX", messageId);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`${messageId} never arrived. If the provider changed its Message-ID, replies can't be matched.`);
  }
  const subjects = async () => (await h.team.mail.threads(h.maria)).filter((t) => t.subject.includes(tag));
  const textOf = async (subject: string) => (await h.team.mail.thread(h.maria, (await subjects()).find((t) => t.subject.endsWith(subject))!.id)).messages[0]!.text.trim();

  it("brings in mail in unusual encodings on the first sync, and leaves it unread", async () => {
    await send("latin", `Subject: ${tag} latin\r\nContent-Type: text/plain; charset=windows-1252\r\nContent-Transfer-Encoding: quoted-printable`, "Caf=E9 =80 5 =93ok=94\r\n");
    await send("jp", `Subject: ${tag} jp\r\nContent-Type: text/plain; charset=iso-2022-jp\r\nContent-Transfer-Encoding: 7bit`, Buffer.from("1b2442467c4b5c1b28420d0a", "hex"));
    await send("wrong", `Subject: ${tag} wrong\r\nContent-Type: text/plain; charset=no-such-charset\r\nContent-Transfer-Encoding: base64`, `${Buffer.from("still arrives").toString("base64")}\r\n`);
    await send("subject", `Subject: =?utf-8?B?${Buffer.from(`${tag} 🎉 é`).toString("base64")}?=\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64`, `${Buffer.from("<p>Only <b>HTML</b> ✓</p>").toString("base64")}\r\n`);
    for (const n of ["latin", "jp", "wrong", "subject"]) await arrived(id(n));
    box = await h.team.mail.addMailbox(h.maria, { name: "Check", address, shared: false, server: { ...config, password } });
    await h.team.mail.check(h.maria);
    expect((await h.team.mail.mailboxes(h.maria))[0]).toMatchObject({ lastError: null });
    expect(await textOf("latin")).toBe("Café € 5 “ok”");
    expect(await textOf("jp")).toBe("日本");
    expect(await textOf("wrong")).toContain("still arrives");
    expect(await textOf("🎉 é")).toBe("Only HTML ✓");
    for (const n of ["latin", "jp", "wrong", "subject"]) expect((await arrived(id(n))).flags!.has("\\Seen"), `${n} is still unread`).toBe(false);
  });

  it("sends with attachments, keeps one copy in Sent, and puts the reply in the same thread", async () => {
    const data = randomBytes(300_000);
    const files = [(await h.team.mail.attach(h.maria, "data.bin", data)).id, (await h.team.mail.attach(h.maria, "Übersicht €.csv", Buffer.from("a,b\r\n"))).id];
    const m = await h.team.mail.compose(h.maria, { mailboxId: box, to: address, subject: `${tag} out`, text: "Grüße ✓", attachments: files });
    expect(await h.team.mail.deliver()).toBe(1);
    const sent = await h.team.mail.thread(h.maria, m.threadId);
    expect(sent.messages[0]).toMatchObject({ state: "sent", error: null });

    const got = await simpleParser((await arrived(m.messageId)).source!);
    expect(got.text).toContain("Grüße ✓");
    expect(got.attachments.map((a) => a.filename)).toEqual(["data.bin", "Übersicht €.csv"]);
    expect(got.attachments[0]!.content.equals(data)).toBe(true);

    // A provider that files it itself can take a moment.
    await new Promise((r) => setTimeout(r, 5000));
    const folder = await look(async (c) => (await c.list()).find((f) => f.specialUse === "\\Sent")?.path);
    expect(folder, "a Sent folder").toBeTruthy();
    expect(await find(folder!, m.messageId)).toHaveLength(1);

    await send("reply", `Subject: Re: ${tag} out\r\nIn-Reply-To: ${m.messageId}\r\nReferences: ${m.messageId}\r\nContent-Type: text/plain; charset=utf-8`, "Answering\r\n");
    await arrived(id("reply"));
    await h.team.mail.check(h.maria);
    expect((await h.team.mail.thread(h.maria, m.threadId)).messages.map((x) => x.text.trim())).toEqual(["Grüße ✓", "Answering"]);
  });

  it("flags, archives, deletes and restores single messages, and touches nothing else", async () => {
    const put = (n: string, flags: string[] = []) => look((c) => c.append("INBOX", `From: x@example.org\r\nTo: ${address}\r\nSubject: ${tag} ${n}\r\nMessage-ID: ${id(n)}\r\n\r\nHello\r\n`, flags));
    for (const n of ["one", "two", "one-more"]) await put(n);
    // Marked as deleted by another program, and not to be erased by us.
    await put("marked", ["\\Deleted"]);
    const change = (x: object, ...ns: string[]) => transport.change(config, { password }, [{ ids: ns.map(id), ...x }]);
    expect(await transport.change(config, { password }, [])).toEqual([]);
    const flags = async (folder: string, n: string) => (await find(folder, id(n))).map((m) => [...(m as { flags?: Set<string> }).flags!].filter((f) => f === "\\Seen" || f === "\\Flagged").sort());

    expect(await change({ seen: true, flagged: true }, "one", "two")).toEqual([null]);
    expect([await flags("INBOX", "one"), await flags("INBOX", "two")]).toEqual([[["\\Seen"]], [["\\Flagged", "\\Seen"]]]);
    expect(await change({ seen: false, flagged: false }, "one", "two")).toEqual([null]);
    expect([await flags("INBOX", "one"), await flags("INBOX", "two")]).toEqual([[["\\Seen"]], [[]]]);

    expect(await change({ place: "archive" }, "one", "two")).toEqual([null]);
    // Again, as after a lost answer.
    expect(await change({ place: "archive" }, "one", "two")).toEqual([null]);
    const folders = await look((c) => c.list());
    const trash = async () => (await look((c) => c.list())).find((f) => f.specialUse === "\\Trash" || f.path === "Trash")!.path;
    const archive = (folders.find((f) => f.specialUse === "\\All") ?? folders.find((f) => f.specialUse === "\\Archive") ?? folders.find((f) => /archive/i.test(f.path)))!.path;
    const where = async (n: string) => ({ inbox: (await find("INBOX", id(n))).length, archive: (await find(archive, id(n))).length, trash: (await find(await trash().catch(() => "INBOX"), id(n))).length });
    expect(await flags("INBOX", "one")).toEqual([]);
    expect(await flags(archive, "one")).toHaveLength(1);
    expect(await change({ place: "trash" }, "one", "two", "never-there")).toEqual([null]);
    expect(await where("two")).toEqual({ inbox: 0, archive: 0, trash: 1 });
    // Filing it otherwise leaves the trash alone, unless it was restored.
    expect(await change({ place: "inbox" }, "one", "two")).toEqual([null]);
    expect(await where("two")).toMatchObject({ inbox: 0, trash: 1 });
    expect(await change({ place: "inbox", restored: true }, "one", "two")).toEqual([null]);
    expect(await where("two")).toMatchObject({ inbox: 1, trash: 0 });
    // One whose ID only starts the same, and one marked as deleted, are where they were.
    expect(await where("one-more")).toMatchObject({ inbox: 1, trash: 0 });
    expect(await where("marked")).toMatchObject({ inbox: 1 });
  });

  it("notices what changes in every folder, and only that", async () => {
    const folders = new Map<string, FolderState>();
    const copies = new Map<string, Map<number, FolderCopy>>();
    let news = 0;
    const whole: string[] = [];
    let want: string | null = null;
    const watch = async () => {
      news = 0;
      await transport.look(config, { password }, {
        since: new Date(Date.now() - 2 * 86_400_000),
        folders: [...folders.values()],
        known: async (place) => [...copies.get(place)!.keys()],
        async found(place, n) {
          if (!n) return void (folders.delete(place), copies.delete(place));
          news++;
          folders.set(place, n.state);
          const c = n.fresh ? new Map<number, FolderCopy>() : copies.get(place)!;
          copies.set(place, c);
          for (const uid of n.gone) c.delete(uid);
          for (const x of n.added) c.set(x.uid, x);
          for (const x of n.changed) Object.assign(c.get(x.uid)!, x);
        },
        wanted: async () => [...copies].map(([place, c]) => ({ place: place as FolderState["place"], uids: [...c.values()].filter((x) => x.messageId === want).map((x) => x.uid) })),
        each: async (_p, m) => void whole.push(m.source!.toString()),
      });
    };
    // Gmail's archive is All Mail, which has what's in the inbox too.
    const everything = await look(async (c) => c.capabilities.has("X-GM-EXT-1"));
    const twice = (place: string, n: string) => everything && place === "archive" && [...(copies.get("inbox")?.values() ?? [])].some((x) => x.messageId === id(n));
    const seenAs = (n: string) => [...copies].filter(([place]) => !twice(place, n)).flatMap(([place, c]) => [...c.values()].filter((x) => x.messageId === id(n)).map((x) => `${place}${x.seen ? " seen" : ""}${x.flagged ? " flagged" : ""}`)).sort();
    const put = (n: string) => look((c) => c.append("INBOX", `From: x@example.org\r\nSubject: ${n}\r\nMessage-ID: ${id(n)}\r\n\r\nHello\r\n`));
    const change = (x: object, n: string) => transport.change(config, { password }, [{ ids: [id(n)], ...x }]);
    await put("w1");
    await put("w2");
    await watch();
    expect([seenAs("w1"), seenAs("w2")]).toEqual([["inbox"], ["inbox"]]);
    await watch();
    await put("w3");
    await change({ seen: true, flagged: true }, "w1");
    want = id("w3");
    await watch();
    expect([seenAs("w1"), seenAs("w2"), seenAs("w3")]).toEqual([["inbox seen flagged"], ["inbox"], ["inbox"]]);
    expect(whole).toEqual([expect.stringContaining("Subject: w3")]);
    want = null;
    await change({ place: "archive" }, "w1");
    await change({ place: "trash" }, "w2");
    await watch();
    expect([seenAs("w1"), seenAs("w2"), seenAs("w3")]).toEqual([["archive seen flagged"], ["trash"], ["inbox"]]);
    await change({ place: "inbox", restored: true }, "w2");
    await watch();
    expect(seenAs("w2")).toEqual(["inbox"]);
    // Every message out of a folder.
    for (const n of ["w1", "w2", "w3"]) await change({ place: "trash" }, n);
    await watch();
    expect([seenAs("w1"), seenAs("w2"), seenAs("w3")]).toEqual([["trash seen flagged"], ["trash"], ["trash"]]);
    if ([...folders.values()].every((f) => f.key)) {
      await watch();
      expect(news, "nothing new in a folder where nothing happened").toBe(0);
    }
  });

  it("says so when the password is wrong", async () => {
    await expect(transport.verify(config, { password: "not-the-password" })).rejects.toMatchObject({ permanent: true, refused: true });
  });
});
