import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { type AccountChange, MailProblem, type MailTransport } from "../src/server";
import { setup, type Setup } from "./helpers";

/** Stands in for a mail account. */
const inbox: string[] = [];
let asked: AccountChange[][] = [];
let answer: (changes: AccountChange[]) => Promise<(MailProblem | null)[]>;
const fine = async (changes: AccountChange[]) => changes.map(() => null);
const transport: MailTransport = {
  verify: async () => {},
  async receive(_c, _a, cursor, each) {
    for (const [i, raw] of inbox.entries()) if (i + 1 > cursor.lastUid) await each({ uid: i + 1, source: Buffer.from(raw), envelope: { from: "a@x.org", subject: "", messageId: "", date: new Date() } }, "1");
  },
  look: async () => {},
  async change(_c, _a, changes) {
    asked.push(changes);
    return answer(changes);
  },
  send: async () => {},
};
const server = { user: "desk", password: "p", imap: { host: "mail.test", port: 993, secure: true }, smtp: { host: "mail.test", port: 465, secure: true } };

const h = (await setup(transport)) as Setup;

describe.skipIf(!h)("changing the mail account too", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  let desk = "";
  let n = 0;
  beforeEach(() => {
    asked = [];
    answer = fine;
  });
  const arrive = async (subject: string, more = "") => {
    inbox.push(`From: Ada <ada@x.org>\r\nTo: desk@example.test\r\nSubject: ${subject}\r\nMessage-ID: <${++n}@x.org>\r\nDate: Tue, 22 Dec 2026 10:00:${String(n).padStart(2, "0")} +0000\r\n${more}\r\nHello`);
    await team.mail.check(maria);
    return { id: (await team.mail.threads(maria)).find((t) => t.subject === subject)!.id, mid: `<${n}@x.org>` };
  };
  const row = async (id: string) => (await h.pool.query("select * from team_mail_threads where id = $1", [id])).rows[0];
  const dueNow = () => h.pool.query("update team_mail_threads set changes_at = now() where changes_at is not null");
  const box = async () => (await team.mail.mailboxes(maria)).find((b) => b.id === desk)!;

  it("leaves the account alone until it's turned on, which takes an admin for a shared mailbox", async () => {
    desk = await team.mail.addMailbox(maria, { name: "Desk", address: "desk@example.test", shared: true, server });
    const { id } = await arrive("Before");
    await team.mail.setArchived(james, id, true);
    await team.mail.setTrashed(james, id, true);
    expect(await team.mail.pushChanges()).toBe(0);
    expect(await box()).toMatchObject({ writesBack: false, stuck: null });

    await expect(team.mail.setWritesBack(james, desk, true)).rejects.toThrow();
    await expect(team.mail.setWritesBack(lena, desk, true)).rejects.toThrow("access");
    await expect(team.mail.setWritesBack(other, desk, true)).rejects.toMatchObject({ code: "not_found" });
    const local = await team.mail.addMailbox(maria, { name: "In", address: "in@example.test", shared: false });
    await expect(team.mail.setWritesBack(maria, local, true)).rejects.toThrow("no account outside");
    answer = async () => {
      throw new MailProblem("This server can't.", true);
    };
    await expect(team.mail.setWritesBack(maria, desk, true)).rejects.toThrow("This server can't.");
    expect((await box()).writesBack).toBe(false);
    answer = fine;
    await team.mail.setWritesBack(maria, desk, true);
    expect((await box()).writesBack).toBe(true);
    // What was done before stays as it was.
    expect(await team.mail.pushChanges()).toBe(0);
  });

  it("makes each change once, as things are by then", async () => {
    const { id, mid } = await arrive("One");
    await team.mail.setUnread(james, id, false);
    await team.mail.pushChanges();
    await team.mail.setFlagged(james, id, true);
    await team.mail.setFlagged(james, id, true);
    await team.mail.pushChanges();
    await team.mail.setUnread(james, id, true);
    await team.mail.setArchived(james, id, true);
    await team.mail.pushChanges();
    await team.mail.setTrashed(james, id, true);
    await team.mail.pushChanges();
    await team.mail.setTrashed(james, id, false);
    await team.mail.pushChanges();
    expect(await team.mail.pushChanges()).toBe(0);
    expect(asked).toEqual([
      [{ ids: [mid], seen: true }],
      [{ ids: [mid], flagged: true }],
      // Marked unread and then archived, which reads it.
      [{ ids: [mid], seen: true, place: "archive", restored: false }],
      [{ ids: [mid], place: "trash", restored: false }],
      // Back where it was.
      [{ ids: [mid], place: "archive", restored: true }],
    ]);
  });

  it("only lets those who work from the mailbox file its mail", async () => {
    const { id } = await arrive("Guarded");
    for (const act of [team.mail.setFlagged, team.mail.setTrashed, team.mail.setArchived, team.mail.setUnread]) {
      await expect(act(lena, id, true)).rejects.toThrow("access");
      await expect(act(other, id, true)).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(team.mail.settleChanges(other, desk, true)).rejects.toMatchObject({ code: "not_found" });
    expect(await team.mail.pushChanges()).toBe(0);
  });

  it("shows trash and flagged mail in their own places, and a new answer brings mail back", async () => {
    const { id, mid } = await arrive("Placed");
    const seen = async () => {
      const views = await Promise.all((["inbox", "flagged", "archive", "trash"] as const).map(async (view) => ((await team.mail.threads(maria, { view })).some((t) => t.id === id) ? view : null)));
      return views.filter(Boolean);
    };
    const unread = (await box()).unread;
    await team.mail.setFlagged(maria, id, true);
    expect(await seen()).toEqual(["inbox", "flagged"]);
    await team.mail.setTrashed(maria, id, true);
    expect(await seen()).toEqual(["trash"]);
    expect((await box()).unread).toBe(unread - 1);
    expect((await team.search(maria, "Placed")).filter((r) => r.kind === "thread")).toEqual([]);
    inbox.push(`From: ada@x.org\r\nSubject: Re: Placed\r\nMessage-ID: <again@x.org>\r\nIn-Reply-To: ${mid}\r\nReferences: ${mid}\r\n\r\nAgain`);
    await team.mail.check(maria);
    expect(await seen()).toEqual(["inbox", "flagged"]);
    await team.mail.pushChanges();
  });

  it("tries again after a failure, then says so, and can be told to stop", async () => {
    const good = await arrive("Good");
    const bad = await arrive("Bad");
    await team.mail.setFlagged(maria, good.id, true);
    await team.mail.setFlagged(maria, bad.id, true);
    answer = async (c) => c.map((x) => (x.ids[0] === bad.mid ? new MailProblem("Not that one.", false) : null));
    expect(await team.mail.pushChanges()).toBe(1);
    expect(await row(good.id)).toMatchObject({ changes: [], changes_at: null });
    const waiting = await row(bad.id);
    expect(waiting).toMatchObject({ changes: ["flagged"], changes_tries: 1, changes_error: null });
    expect(waiting.changes_at.getTime()).toBeGreaterThan(Date.now() + 30_000);
    expect((await box()).stuck).toBeNull();
    await h.pool.query("update team_mail_threads set changes_tries = 29 where id = $1", [bad.id]);
    await dueNow();
    await team.mail.pushChanges();
    expect((await box()).stuck).toEqual({ count: 1, error: "Not that one." });
    await dueNow();
    expect(await team.mail.pushChanges()).toBe(0);

    answer = fine;
    await team.mail.settleChanges(james, desk, true);
    expect(await team.mail.pushChanges()).toBe(1);
    expect(asked.at(-1)).toEqual([{ ids: [bad.mid], flagged: true }]);
    expect((await box()).stuck).toBeNull();

    // For good, straight away; and left be.
    answer = async () => {
      throw new MailProblem("Wrong password.", true, true);
    };
    await team.mail.setFlagged(maria, bad.id, false);
    await team.mail.pushChanges();
    expect((await box()).stuck).toMatchObject({ count: 1, error: "Wrong password." });
    await team.mail.settleChanges(james, desk, false);
    expect(await row(bad.id)).toMatchObject({ changes: [], changes_error: null, flagged: false });
  });

  it("doesn't take a change made during an update for done, or make one twice at once", async () => {
    const { id, mid } = await arrive("Busy");
    await team.mail.setFlagged(maria, id, true);
    answer = async (c) => {
      answer = fine;
      expect(await team.mail.pushChanges()).toBe(0);
      await team.mail.setTrashed(james, id, true);
      return fine(c);
    };
    await team.mail.pushChanges();
    expect(asked).toEqual([[{ ids: [mid], flagged: true }], [{ ids: [mid], seen: true, flagged: true, place: "trash", restored: false }]]);
    expect(await row(id)).toMatchObject({ changes: [], changes_at: null });
  });

  it("drops what's waiting when it's turned off", async () => {
    const { id } = await arrive("Off");
    await team.mail.setFlagged(maria, id, true);
    await team.mail.setWritesBack(maria, desk, false);
    expect(asked).toEqual([]);
    expect(await team.mail.pushChanges()).toBe(0);
    await team.mail.setWritesBack(maria, desk, true);
    expect(await team.mail.pushChanges()).toBe(0);
    expect(await row(id)).toMatchObject({ flagged: true, changes: [] });
  });

  it("has nothing to do in the account for mail that was only sent", async () => {
    const m = await team.mail.compose(maria, { mailboxId: desk, to: "ada@x.org", subject: "Sent", text: "x" });
    await team.mail.setFlagged(maria, m.threadId, true);
    asked = [];
    expect(await team.mail.pushChanges()).toBe(1);
    expect(asked).toEqual([]);
  });
});
