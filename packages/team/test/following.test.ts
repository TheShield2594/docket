import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AccountChange, type FolderNews, type FolderWatcher, MailProblem, type MailTransport } from "../src/server";
import { stepsOf } from "../src/server/mail";
import { setup, type Setup } from "./helpers";

type Place = "inbox" | "archive" | "trash" | "sent";
interface Kept {
  uid: number;
  id: string;
  raw: string;
  seen: boolean;
  flagged: boolean;
  draft: boolean;
  at: Date;
}
/** Stands in for a mail account, with its folders. */
const account = { folders: {} as Record<Place, Kept[]>, validity: "1", next: 1, broken: null as Error | null, looked: 0 };
let during: (() => Promise<unknown>) | null = null;

const transport: MailTransport = {
  verify: async () => {},
  async receive(_c, _a, cursor, each) {
    for (const m of [...account.folders.inbox]) if (m.uid > cursor.lastUid) await each({ uid: m.uid, source: Buffer.from(m.raw), envelope: { from: "", subject: "", messageId: m.id, date: m.at } }, "1");
  },
  async look(_c, _a, w: FolderWatcher) {
    account.looked++;
    for (const place of ["sent", "archive", "trash", "inbox"] as const) {
      const before = w.folders.find((f) => f.place === place);
      const fresh = before?.uidValidity !== account.validity;
      const known = new Set(fresh ? [] : await w.known(place));
      const there = account.folders[place];
      const news: FolderNews = {
        state: { place, path: place, uidValidity: account.validity, firstUid: 1, key: null, modseq: null },
        fresh,
        added: there.filter((m) => !known.has(m.uid)).map((m) => ({ uid: m.uid, messageId: m.id, seen: m.seen, flagged: m.flagged, draft: m.draft, arrivedAt: m.at })),
        changed: there.filter((m) => known.has(m.uid)),
        gone: [...known].filter((u) => !there.some((m) => m.uid === u)),
      };
      if (account.broken && place === "inbox") throw account.broken;
      await w.found(place, news);
    }
    await during?.();
    for (const { place, uids } of await w.wanted())
      for (const m of account.folders[place]) if (uids.includes(m.uid)) await w.each(place, { uid: m.uid, source: Buffer.from(m.raw), envelope: { from: "", subject: "", messageId: m.id, date: m.at } });
  },
  async change(_c, _a, changes: AccountChange[]) {
    for (const x of changes)
      for (const [i, id] of x.ids.entries()) {
        const newest = i === x.ids.length - 1;
        for (const m of Object.values(account.folders).flat().filter((k) => k.id === id)) {
          if (x.seen !== undefined && (x.seen || newest)) m.seen = x.seen;
          if (x.flagged !== undefined && (!x.flagged || newest)) m.flagged = x.flagged;
        }
        if (x.place) move(id, x.place);
      }
    return changes.map(() => null);
  },
  send: async () => {},
};
const server = { user: "desk", password: "p", imap: { host: "mail.test", port: 993, secure: true }, smtp: { host: "mail.test", port: 465, secure: true } };
let clock = Date.now() - 3_600_000;
function put(place: Place, id: string, over: { subject?: string; from?: string; to?: string; refs?: string; more?: string; seen?: boolean; draft?: boolean; at?: Date } = {}) {
  const at = over.at ?? new Date((clock += 1000));
  const raw = `From: ${over.from ?? "Ada <ada@x.org>"}\r\nTo: ${over.to ?? "me@example.test"}\r\nSubject: ${over.subject ?? id}\r\nMessage-ID: <${id}@x.org>\r\nDate: ${at.toUTCString()}\r\n${over.refs ? `In-Reply-To: <${over.refs}@x.org>\r\nReferences: <${over.refs}@x.org>\r\n` : ""}${over.more ?? ""}\r\nText of ${id}`;
  account.folders[place].push({ uid: account.next++, id: `<${id}@x.org>`, raw, seen: over.seen ?? false, flagged: false, draft: over.draft ?? false, at });
}
function take(id: string): Kept | undefined {
  for (const list of Object.values(account.folders)) {
    const i = list.findIndex((m) => m.id === id);
    if (i >= 0) return list.splice(i, 1)[0];
  }
}
function move(id: string, to: Place | null) {
  const m = take(id);
  if (m && to) account.folders[to].push({ ...m, uid: account.next++ });
}
const there = (id: string) => Object.values(account.folders).flat().find((m) => m.id === `<${id}@x.org>`)!;

const h = (await setup(transport)) as Setup;

describe("what a change in the account means here", () => {
  const t = { unread: true, flagged: false, archivedAt: null, trashedAt: null };
  const m = (before: [string | null, boolean?, boolean?], now: [string, boolean?, boolean?] | null) => ({ before: { place: before[0] as never, seen: before[1] ?? false, flagged: before[2] ?? false }, now: now && { place: now[0] as never, seen: now[1] ?? false, flagged: now[2] ?? false } });
  it("moves a conversation once nothing of it is left in the inbox", () => {
    expect(stepsOf(t, [m(["inbox"], ["archive"]), m(["inbox"], ["inbox"])])).toEqual({});
    expect(stepsOf(t, [m(["inbox"], ["archive"]), m(["inbox"], ["trash"])])).toEqual({ archivedAt: expect.any(Date) });
    expect(stepsOf(t, [m(["inbox"], ["trash"]), m(["away"], null)])).toEqual({ trashedAt: expect.any(Date) });
    expect(stepsOf(t, [m(["inbox"], null)])).toEqual({ archivedAt: expect.any(Date) });
    expect(stepsOf({ ...t, trashedAt: new Date() }, [m(["trash"], null)])).toEqual({});
    expect(stepsOf({ ...t, trashedAt: new Date() }, [m(["trash"], ["inbox"])])).toEqual({ trashedAt: null });
    expect(stepsOf(t, [m([null], null)])).toEqual({});
    expect(stepsOf(t, [])).toEqual({});
  });
  it("is unread when its newest message is", () => {
    expect(stepsOf(t, [m(["inbox"], ["inbox", true]), m(["inbox"], ["inbox"])])).toEqual({});
    expect(stepsOf(t, [m(["inbox"], ["inbox"]), m(["inbox"], ["inbox", true])])).toEqual({ unread: false });
    expect(stepsOf({ ...t, unread: false }, [m(["inbox", true], ["inbox", false])])).toEqual({ unread: true });
    expect(stepsOf({ ...t, flagged: true }, [m(["inbox", false, true], ["inbox"]), m(["inbox", false, true], ["inbox", false, true])])).toEqual({});
  });
});

describe.skipIf(!h)("keeping a mailbox in step", () => {
  afterAll(() => h?.drop());
  const { team, maria, james } = h ?? ({} as Setup);
  let box = "";
  const check = () => team.mail.check(maria);
  const where = async (subject: string) => {
    for (const view of ["inbox", "archive", "trash", "sent"] as const) {
      const t = (await team.mail.threads(maria, { view })).find((x) => x.subject === subject);
      if (t) return { view, unread: t.unread, flagged: t.flagged, count: t.count, id: t.id };
    }
    return null;
  };
  const sync = async () => {
    await team.mail.pushChanges();
    await h.pool.query("update team_mail_threads set changes_done_at = changes_done_at - interval '1 minute'");
    await check();
  };
  beforeEach(() => {
    during = null;
    account.broken = null;
  });
  beforeAll(async () => {
    account.folders = { inbox: [], archive: [], trash: [], sent: [] };
    for (const id of ["old-here", "old-there", "steady"]) put("inbox", id);
    put("sent", "mine-before", { from: "me@example.test", to: "ada@x.org" });
    box = await team.mail.addMailbox(maria, { name: "Me", address: "me@example.test", shared: false, server });
    await check();
  });

  it("looks at nothing but the inbox until it's turned on, and changes nothing by being turned on", async () => {
    expect(account.looked).toBe(0);
    await team.mail.setArchived(maria, (await where("old-here"))!.id, true);
    move("<old-there@x.org>", "archive");
    there("steady").seen = true;
    await team.mail.setWritesBack(maria, box, true);
    put("archive", "filed", { seen: true });
    put("archive", "ancient", { at: new Date(Date.now() - 90 * 86_400_000) });
    put("archive", "unfinished", { draft: true });
    put("trash", "thrown");
    await sync();
    expect(await where("old-here")).toMatchObject({ view: "archive" });
    expect(await where("old-there")).toMatchObject({ view: "inbox" });
    expect(await where("steady")).toMatchObject({ view: "inbox", unread: true });
    // Mail from the other folders comes in, except drafts, trash and what's older than the rest.
    expect(await where("filed")).toMatchObject({ view: "archive", unread: false });
    expect(await where("mine-before")).toMatchObject({ view: "sent", unread: false });
    for (const s of ["ancient", "unfinished", "thrown"]) expect(await where(s)).toBeNull();
    await sync();
    expect(await where("old-there")).toMatchObject({ view: "inbox" });
  });

  it("follows reading, flagging and moving, there and back", async () => {
    put("inbox", "one");
    await sync();
    const id = (await where("one"))!.id;
    const unreadNotes = async () => (await h.pool.query("select 1 from team_notifications where entity_id = $1 and read_at is null", [id])).rowCount;
    expect(await unreadNotes()).toBe(1);
    Object.assign(there("one"), { seen: true, flagged: true });
    await sync();
    expect(await where("one")).toMatchObject({ view: "inbox", unread: false, flagged: true });
    expect(await unreadNotes()).toBe(0);
    Object.assign(there("one"), { seen: false, flagged: false });
    await sync();
    expect(await where("one")).toMatchObject({ unread: true, flagged: false });
    for (const [to, view] of [["archive", "archive"], ["inbox", "inbox"], ["trash", "trash"], ["archive", "archive"], ["inbox", "inbox"]] as const) {
      move("<one@x.org>", to);
      await sync();
      expect(await where("one")).toMatchObject({ view, count: 1 });
    }
    // Into a folder we don't look at.
    move("<one@x.org>", null);
    await sync();
    expect(await where("one")).toMatchObject({ view: "archive" });
  });

  it("has mail that was read before it got here come in read", async () => {
    put("inbox", "read-already", { seen: true });
    await sync();
    expect(await where("read-already")).toMatchObject({ view: "inbox", unread: false });
  });

  it("isn't confused by its own changes, and leaves emptied trash alone", async () => {
    put("inbox", "own");
    await sync();
    const { id } = (await where("own"))!;
    for (const [act, on, view] of [["setFlagged", true, "inbox"], ["setArchived", true, "archive"], ["setArchived", false, "inbox"], ["setTrashed", true, "trash"], ["setTrashed", false, "inbox"], ["setTrashed", true, "trash"]] as const) {
      await team.mail[act](maria, id, on);
      await sync();
      expect(await where("own")).toMatchObject({ view, flagged: true });
      await sync();
      expect(await where("own")).toMatchObject({ view });
    }
    expect(account.folders.trash.some((m) => m.id === "<own@x.org>")).toBe(true);
    move("<own@x.org>", null);
    await sync();
    expect(await where("own")).toMatchObject({ view: "trash" });
  });

  it("puts what was done here first while that's still on its way, then takes in the rest", async () => {
    put("inbox", "both");
    await sync();
    const { id } = (await where("both"))!;
    await team.mail.setArchived(maria, id, true);
    move("<both@x.org>", "trash");
    there("both").flagged = true;
    await check();
    expect(await where("both")).toMatchObject({ view: "archive", flagged: false });
    await sync();
    expect(await where("both")).toMatchObject({ view: "archive", flagged: true });
    expect(account.folders.archive.some((m) => m.id === "<both@x.org>")).toBe(true);
    // Changed here and made there while the account was being looked at: what was seen is out of date.
    put("inbox", "during");
    await sync();
    there("during").seen = true;
    during = async () => {
      during = null;
      await team.mail.setUnread(maria, (await where("during"))!.id, false);
      await team.mail.setUnread(maria, (await where("during"))!.id, true);
      await team.mail.pushChanges();
    };
    await check();
    expect(await where("during")).toMatchObject({ unread: true });
    await sync();
    expect(await where("during")).toMatchObject({ unread: true });
  });

  it("puts mail sent elsewhere in its conversation, whichever comes first, without moving it", async () => {
    put("inbox", "q");
    await sync();
    move("<q@x.org>", "archive");
    put("sent", "a", { from: "me@example.test", to: "ada@x.org", refs: "q", subject: "Re: q", more: "Bcc: hid@z.org\r\n" });
    await sync();
    const q = (await where("q"))!;
    expect(q).toMatchObject({ view: "archive", count: 2 });
    const [, mine] = (await team.mail.thread(maria, q.id)).messages;
    expect(mine).toMatchObject({ state: "sent", authorName: null, bcc: [{ address: "hid@z.org" }], text: expect.stringContaining("Text of a") });
    // The answer is in the inbox before we've seen what it answers.
    put("inbox", "answer", { refs: "start", subject: "Re: start" });
    put("sent", "start", { from: "me@example.test", to: "ada@x.org" });
    await sync();
    expect(await where("Re: start")).toMatchObject({ view: "inbox", unread: true, count: 2 });
    expect(await where("start")).toBeNull();
  });

  it("knows its own sent mail, under another Message-ID too", async () => {
    const m = await team.mail.compose(maria, { mailboxId: box, to: "ada@x.org", cc: "cy@x.org", subject: "From here", text: "Text of  renamed" });
    await team.mail.deliver();
    put("sent", "renamed", { from: "me@example.test", to: "cy@x.org, ada@x.org", subject: "From here", at: new Date() });
    await sync();
    await sync();
    expect((await team.mail.threads(maria, { view: "sent" })).filter((t) => t.subject === "From here")).toHaveLength(1);
    expect((await team.mail.thread(maria, m.threadId)).messages).toHaveLength(1);
  });

  it("keeps a message sent elsewhere that's only like one sent from here", async () => {
    await team.mail.compose(maria, { mailboxId: box, to: "ada@x.org", subject: "Alike", text: "First try" });
    await team.mail.deliver();
    put("sent", "second-try", { from: "me@example.test", to: "ada@x.org", subject: "Alike", at: new Date() });
    await sync();
    expect((await team.mail.threads(maria, { view: "sent" })).filter((t) => t.subject === "Alike")).toHaveLength(2);
  });

  it("takes an answer that was filed straight away as one, but keeps a flag off that was taken off here", async () => {
    put("inbox", "rule");
    await sync();
    const { id } = (await where("rule"))!;
    await team.mail.setFlagged(maria, id, true);
    await sync();
    await team.mail.setUnread(maria, id, false);
    await team.mail.snooze(maria, id, new Date(Date.now() + 3_600_000));
    await team.mail.setFlagged(maria, id, false);
    put("archive", "ruled", { refs: "rule", subject: "Re: rule" });
    there("ruled").flagged = true;
    // Without sending the change first.
    await check();
    expect(await where("rule")).toMatchObject({ view: "inbox", unread: true, flagged: false, count: 2 });
    await sync();
    expect(there("ruled").flagged).toBe(false);
  });

  it("changes nothing when the server fails halfway or renumbers its messages", async () => {
    put("inbox", "safe");
    await sync();
    const before = await team.mail.threads(maria);
    account.broken = new MailProblem("Not now.", false);
    const kept = account.folders.inbox;
    account.folders.inbox = [];
    await check();
    expect((await team.mail.threads(maria)).map((t) => t.id)).toEqual(before.map((t) => t.id));
    expect((await team.mail.mailboxes(maria)).find((b) => b.id === box)!.lastError).toContain("Not now.");
    account.folders.inbox = kept;
    account.broken = null;
    account.validity = "2";
    account.folders.inbox = kept.map((m) => ({ ...m, uid: account.next++ })).filter((m) => m.id !== "<steady@x.org>");
    await sync();
    expect((await team.mail.threads(maria)).map((t) => t.id)).toEqual(before.map((t) => t.id));
    expect((await team.mail.mailboxes(maria)).find((b) => b.id === box)!.lastError).toBeNull();
    // And carries on from there.
    move("<safe@x.org>", "archive");
    await sync();
    expect(await where("safe")).toMatchObject({ view: "archive" });
  });

  it("ends a snooze when it's archived in the account, and not when it's only read there", async () => {
    put("inbox", "napping");
    await sync();
    const { id } = (await where("napping"))!;
    await team.mail.snooze(maria, id, new Date(Date.now() + 3_600_000));
    there("napping").seen = true;
    await sync();
    const snoozed = async () => (await team.mail.threads(maria, { view: "snoozed" })).map((t) => [t.subject, t.unread]);
    expect(await snoozed()).toEqual([["napping", false]]);
    move("<napping@x.org>", "archive");
    await sync();
    expect(await snoozed()).toEqual([]);
    expect(await where("napping")).toMatchObject({ view: "archive" });
  });

  it("stops looking when it's turned off, and starts afresh when it's turned on again", async () => {
    put("inbox", "pause");
    await sync();
    during = async () => {
      during = null;
      there("pause").seen = true;
      await team.mail.setWritesBack(maria, box, false);
    };
    await check();
    expect(await where("pause")).toMatchObject({ unread: true });
    expect((await h.pool.query("select 1 from team_mail_copies")).rowCount).toBe(0);
    const n = account.looked;
    move("<pause@x.org>", "archive");
    await check();
    expect(account.looked).toBe(n);
    await team.mail.setWritesBack(maria, box, true);
    await sync();
    await sync();
    expect(await where("pause")).toMatchObject({ view: "inbox", unread: true });
    await expect(team.mail.thread(james, (await where("pause"))!.id)).rejects.toMatchObject({ code: "not_found" });
    await team.mail.removeMailbox(maria, box);
    expect((await h.pool.query("select 1 from team_mail_folders")).rowCount).toBe(0);
  });
});
