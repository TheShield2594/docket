import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mentionToken } from "../src/text/index";
import { setup, type Setup } from "./helpers";

const h = await setup();
describe.skipIf(!h)("rules, notes, muting and searching in mail", () => {
  const { team, maria, james, lena, other } = (h ?? {}) as Setup;
  afterAll(() => h?.drop());
  let desk = "", mine = "", outside = "", hers = "";
  beforeAll(async () => {
    const box = (s: typeof maria, name: string, shared: boolean) => team.mail.addMailbox(s, { name, address: `${name}@example.test`, shared });
    [desk, outside, mine, hers] = [await box(maria, "desk", true), await box(maria, "outside", true), await box(james, "james", false), await box(maria, "maria", false)];
  });
  /** Mail from the "outside" mailbox to others here, which arrives as any mail does. */
  const send = async (to: string, subject: string, text = "Hello", threadId?: string, from = outside, s = maria) => {
    await team.mail.compose(s, { mailboxId: from, to: `${to}@example.test`, subject, text, threadId });
    await team.mail.deliver();
  };
  const find = async (s: typeof maria, mailboxId: string, subject: string) => (await team.mail.threads(s, { mailboxId, view: "all", q: `subject:"${subject}"` }))[0] ?? (await team.mail.threads(s, { mailboxId, view: "trash", q: `subject:"${subject}"` }))[0];
  const told = async (s: typeof maria, id: string) => (await team.inbox.list(s)).filter((n) => n.entityId === id).map((n) => n.type);

  it("does what a rule says to mail as it arrives", async () => {
    const label = await team.mail.addLabel(james, { name: "News", shared: false });
    await team.mail.saveRule(james, null, { mailboxId: null, from: "outside@example.test", subject: "digest", addLabelId: label });
    await team.mail.saveRule(james, null, { mailboxId: mine, labelId: label, archive: true, read: true });
    await send("james", "Weekly digest");
    await send("james", "Lunch");
    const digest = (await find(james, mine, "Weekly digest"))!;
    expect(digest).toMatchObject({ unread: false, labels: [{ name: "News" }] });
    expect(digest.archivedAt).not.toBeNull();
    expect(await told(james, digest.id)).toEqual([]);
    const lunch = (await find(james, mine, "Lunch"))!;
    expect(lunch).toMatchObject({ unread: true, archivedAt: null, labels: [] });
    expect(await told(james, lunch.id)).toEqual(["mail"]);
  });

  it("never touches someone else's own mailbox", async () => {
    await team.mail.saveRule(james, null, { mailboxId: null, from: "outside", archive: true });
    await send("maria", "For Maria");
    expect(await find(maria, hers, "For Maria")).toMatchObject({ archivedAt: null, unread: true });
    await expect(team.mail.saveRule(james, null, { mailboxId: hers, from: "outside", archive: true })).rejects.toThrow("can't see it");
    await expect(team.mail.saveRule(lena, null, { mailboxId: desk, from: "outside", archive: true })).rejects.toThrow("access");
    expect((await team.mail.rules(maria)).map((r) => r.ownerId)).not.toContain(james.user.id);
    // Even if it got in some other way, it does nothing.
    await h!.pool.query("insert into team_mail_rules (id, workspace_id, owner_id, mailbox_id, \"from\", archive) values ('mrl_x', $1, $2, $3, 'outside', true)", [maria.workspaceId, james.user.id, hers]);
    await send("maria", "Again for Maria");
    expect(await find(maria, hers, "Again for Maria")).toMatchObject({ archivedAt: null });
    await h!.pool.query("delete from team_mail_rules where id = 'mrl_x'");
    for (const r of await team.mail.rules(james)) await team.mail.removeRule(james, r.id);
  });

  it("assigns and snoozes in a shared mailbox, with its labels only", async () => {
    const own = await team.mail.addLabel(james, { name: "Mine", shared: false });
    await expect(team.mail.saveRule(james, null, { mailboxId: desk, from: "outside", addLabelId: own })).rejects.toThrow("team's labels");
    await expect(team.mail.saveRule(james, null, { mailboxId: null, from: "outside", assigneeId: lena.user.id })).rejects.toThrow("personal mailbox");
    const id = await team.mail.saveRule(maria, null, { mailboxId: desk, subject: "invoice", assigneeId: james.user.id });
    await team.mail.saveRule(maria, null, { mailboxId: desk, subject: "newsletter", snooze: "tomorrow", tz: "Europe/London" });
    await send("desk", "Invoice 12");
    await send("desk", "Newsletter 3");
    const invoice = (await find(maria, desk, "Invoice 12"))!;
    expect(invoice.assigneeId).toBe(james.user.id);
    expect(await told(james, invoice.id)).toEqual(["assigned"]);
    expect((await find(maria, desk, "Newsletter 3"))!.snoozedUntil!.getTime()).toBeGreaterThan(Date.now());
    // Someone else changing it has it from then on.
    await team.mail.saveRule(james, id, { mailboxId: desk, subject: "invoice", read: true });
    expect((await team.mail.rules(maria)).find((r) => r.id === id)).toMatchObject({ ownerId: james.user.id, assigneeId: null, read: true, stopped: false });
    for (const r of await team.mail.rules(maria)) await team.mail.removeRule(maria, r.id);
  });

  it("stops when whoever made it can't use the mailbox any more", async () => {
    const id = await team.mail.saveRule(maria, null, { mailboxId: desk, from: "outside", archive: true });
    await h!.pool.query("update team_mail_rules set owner_id = 'usr_gone' where id = $1", [id]);
    await send("desk", "After they left");
    expect((await find(maria, desk, "After they left"))!.archivedAt).toBeNull();
    expect((await team.mail.rules(maria))[0]).toMatchObject({ stopped: true });
    await team.mail.removeRule(maria, id);
  });

  it("blocks a sender, and leaves a conversation others are in where it was", async () => {
    await send("james", "Buy now");
    const spam = (await find(james, mine, "Buy now"))!;
    await expect(team.mail.blockSender(james, spam.id, "someone@else.org")).rejects.toThrow("isn't who wrote");
    await team.mail.blockSender(james, spam.id, "outside@example.test");
    await team.mail.blockSender(james, spam.id, "outside@example.test");
    expect((await team.mail.rules(james)).map((r) => [r.from, r.block, r.mailboxId])).toEqual([["outside@example.test", true, null]]);
    expect((await find(james, mine, "Buy now"))!.trashedAt).not.toBeNull();
    await send("james", "Buy more");
    const more = (await find(james, mine, "Buy more"))!;
    expect(more).toMatchObject({ unread: false });
    expect(more.trashedAt).not.toBeNull();
    expect(await told(james, more.id)).toEqual([]);

    await team.mail.setTrashed(james, more.id, false);
    const [theirs] = await team.mail.threads(maria, { mailboxId: outside, view: "sent", q: "subject:\"buy more\"" });
    await send("james", "Re: Buy more", "Still here", theirs!.id);
    expect((await team.mail.thread(james, more.id)).messages).toHaveLength(2);
    expect(await find(james, mine, "Buy more")).toMatchObject({ trashedAt: null, archivedAt: null, unread: false });
    for (const r of await team.mail.rules(james)) await team.mail.removeRule(james, r.id);
  });

  it("keeps a muted conversation out of the inbox, and tells nobody", async () => {
    await send("james", "Long thread");
    const t = (await find(james, mine, "Long thread"))!;
    await team.inbox.setDone(james, (await team.inbox.list(james)).map((n) => n.id), true);
    const before = await team.mail.statesOf(james, [t.id]);
    await team.mail.setMuted(james, t.id, true);
    const [theirs] = await team.mail.threads(maria, { mailboxId: outside, view: "sent", q: "subject:\"long thread\"" });
    await send("james", "Re: Long thread", "More", theirs!.id);
    const now = (await find(james, mine, "Long thread"))!;
    expect(now.archivedAt).not.toBeNull();
    expect(now.unread).toBe(true);
    expect(await told(james, t.id)).toEqual([]);
    // Mail came in since, so there's nothing to put back.
    expect(await team.mail.putBack(james, before)).toBe(0);
    await team.mail.setMuted(james, t.id, false);
    await send("james", "Re: Long thread", "And more", theirs!.id);
    expect((await find(james, mine, "Long thread"))!.archivedAt).toBeNull();
    await expect(team.mail.setMuted(maria, t.id, true)).rejects.toThrow("can't see");
  });

  it("puts back exactly what was done", async () => {
    const list = (await team.mail.threads(james, { mailboxId: mine, view: "all" })).map((t) => t.id);
    await team.mail.setFlagged(james, list[0]!, true);
    const before = await team.mail.statesOf(james, list);
    await team.mail.fileAll(james, list, "trash");
    expect(await team.mail.putBack(james, before)).toBe(list.length);
    expect(await team.mail.statesOf(james, list)).toEqual(before);
    expect(await team.mail.statesOf(maria, list)).toEqual([]);
    await expect(team.mail.putBack(maria, before)).rejects.toThrow("can't see");
  });

  it("doesn't put back over mail that arrived late, and keeps who snoozed it", async () => {
    const t = (await find(james, mine, "Long thread"))!;
    const before = await team.mail.statesOf(james, [t.id]);
    await team.mail.fileAll(james, [t.id], "trash");
    // An older message, so the last one is still the last.
    await h!.pool.query("insert into team_mail_messages select (jsonb_populate_record(m, jsonb_build_object('id', 'mlm_late', 'message_id', '<late@example.test>', 'sent_at', m.sent_at - interval '1 day'))).* from team_mail_messages m where m.thread_id = $1 and m.state = 'received' limit 1", [t.id]);
    expect(await team.mail.putBack(james, before)).toBe(0);
    await h!.pool.query("delete from team_mail_messages where id = 'mlm_late'");
    expect(await team.mail.putBack(james, before)).toBe(1);

    await send("desk", "Whose snooze");
    const w = (await find(maria, desk, "Whose snooze"))!;
    await team.mail.fileAll(maria, [w.id], { until: new Date(Date.now() + 3_600_000) });
    const snoozed = await team.mail.statesOf(james, [w.id]);
    expect(snoozed[0]!.snoozedBy).toBe(maria.user.id);
    await team.mail.fileAll(james, [w.id], "trash");
    await team.mail.putBack(james, snoozed);
    expect(await team.mail.statesOf(james, [w.id])).toEqual(snoozed);
  });

  it("tells nobody they were given a muted conversation", async () => {
    await send("desk", "Noisy");
    const t = (await find(maria, desk, "Noisy"))!;
    await team.inbox.setDone(james, (await team.inbox.list(james)).map((n) => n.id), true);
    await team.mail.setMuted(maria, t.id, true);
    const id = await team.mail.saveRule(maria, null, { mailboxId: desk, subject: "noisy", assigneeId: james.user.id });
    const [theirs] = await team.mail.threads(maria, { mailboxId: outside, view: "sent", q: "subject:noisy" });
    await send("desk", "Re: Noisy", "More", theirs!.id);
    expect(await told(james, t.id)).toEqual([]);
    await team.mail.removeRule(maria, id);
  });

  it("marks all of a list read, and only those unread again", async () => {
    await send("desk", "One");
    await send("desk", "Two");
    const one = (await find(maria, desk, "One"))!.id;
    await team.mail.setUnread(maria, one, false);
    const others = await team.mail.threads(james, { mailboxId: mine, q: "is:unread" });
    const ids = await team.mail.markAllRead(maria, { mailboxId: desk });
    expect(ids).not.toContain(one);
    expect(await team.mail.threads(maria, { mailboxId: desk, q: "is:unread" })).toEqual([]);
    expect((await team.mail.threads(james, { mailboxId: mine, q: "is:unread" })).length).toBe(others.length);
    expect((await team.mail.markSeveral(maria, ids, true)).sort()).toEqual([...ids].sort());
    expect((await team.mail.threads(maria, { mailboxId: desk, q: "is:unread" })).map((t) => t.id)).not.toContain(one);
  });

  it("never sends a note, nor shows it as part of the mail", async () => {
    await send("desk", "A question");
    const t = (await find(maria, desk, "A question"))!;
    await team.mail.assign(maria, t.id, james.user.id);
    await team.inbox.setDone(james, (await team.inbox.list(james)).map((n) => n.id), true);
    await team.mail.addNote(maria, t.id, `Between us: ${mentionToken({ kind: "user", id: lena.user.id, label: "Lena" })} knows`);
    expect(await told(lena, t.id)).toEqual(["mention"]);
    expect(await told(james, t.id)).toEqual(["comment"]);
    expect((await team.mail.notes(lena, t.id)).map((n) => n.name)).toEqual([maria.user.name]);

    await team.mail.compose(maria, { mailboxId: desk, to: "outside@example.test", subject: "Re: A question", text: "The answer", threadId: t.id });
    await team.mail.deliver();
    const { rows } = await h!.pool.query("select m.*, o.html from team_mail_messages m left join team_mail_originals o on o.message_id = m.id");
    expect(JSON.stringify(rows)).toContain("The answer");
    expect(JSON.stringify(rows)).not.toContain("Between us");
    expect(JSON.stringify(await team.mail.thread(maria, t.id))).not.toContain("Between us");
    const draft = await team.mail.forward(maria, (await team.mail.thread(maria, t.id)).messages[0]!.id);
    expect((await team.mail.draft(maria, { id: draft }))!.text).not.toContain("Between us");

    await expect(team.mail.notes(other, t.id)).rejects.toThrow("can't see");
    const own = (await team.mail.threads(james, { mailboxId: mine, view: "all" }))[0]!;
    await expect(team.mail.addNote(james, own.id, "To myself")).rejects.toThrow("personal mailbox");
    await expect(team.mail.addNote(maria, own.id, "Hello")).rejects.toThrow("can't see");
    await expect(team.mail.here(maria, own.id, "looking")).rejects.toThrow("can't see");
  });

  it("searches with operators and words together, only in mailboxes the person sees", async () => {
    const file = await team.mail.attach(maria, "plan.txt", new TextEncoder().encode("plan"));
    await team.mail.compose(maria, { mailboxId: outside, to: '"The Desk" <desk@example.test>', cc: "james@example.test", subject: "Garden plan", text: "The roses need water", attachments: [file.id] });
    await team.mail.deliver();
    const q = async (text: string, s = maria, mailboxId: string | undefined = desk, tz = "UTC") => (await team.mail.threads(s, { mailboxId, view: "all", q: text, tz })).map((t) => t.subject);
    expect(await q("roses from:outside has:attachment")).toEqual(["Garden plan"]);
    expect(await q('to:"the desk" subject:garden')).toEqual(["Garden plan"]);
    expect(await q("to:james roses")).toEqual(["Garden plan"]);
    // Names of parts of an address aren't in it.
    expect(await q("to:address")).toEqual([]);
    expect(await q("roses from:nobody")).toEqual([]);
    expect(await q("roses before:today")).toEqual([]);
    expect(await q("roses after:today")).toEqual(["Garden plan"]);
    expect((await q("has:attachment")).length).toBe(1);
    expect(await q("from:%")).toEqual([]);
    // James has his own copy, which Maria can't find however she asks.
    expect(await q("roses", james, mine)).toEqual(["Garden plan"]);
    expect(await q("roses is:unread from:outside", maria, mine)).toEqual([]);
    expect(await q("roses", other, undefined)).toEqual([]);
  });

  it("keeps searches for whoever made them", async () => {
    const id = await team.mail.saveSearch(james, { name: "Files", q: "has:attachment", mailboxId: mine });
    expect((await team.mail.searches(james)).map((x) => x.name)).toEqual(["Files"]);
    expect(await team.mail.searches(maria)).toEqual([]);
    await team.mail.removeSearch(maria, id);
    await expect(team.mail.saveSearch(maria, { name: "x", q: "y", mailboxId: mine })).rejects.toThrow("can't see it");
    expect(await team.mail.searches(james)).toHaveLength(1);
    await team.mail.removeSearch(james, id);
    expect(await team.mail.searches(james)).toEqual([]);
  });
});
