import { afterAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createLiveBus } from "../src/server";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;

describe.skipIf(!h)("sharing with a conversation", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const missing = { code: "not_found" };
  const room = (name: string, ...people: (typeof maria)[]) => team.chat.createChannel(maria, { name, isPrivate: true, memberIds: people.map((p) => p.user.id) });

  it("lets the people in a channel read a private note, until they leave", async () => {
    const n = await team.notes.create(maria, { title: "Quince plan", text: "secret quince", isPrivate: true });
    const p = { kind: "note", id: n.id };
    const c = await room("plans", james);
    await expect(team.notes.get(james, n.id)).rejects.toMatchObject(missing);
    await team.shares.share(maria, p, c.id, "Have a look:");

    expect((await team.chat.messages(james, c.id)).messages.at(-1)!.body).toBe(`Have a look: ${mentionToken({ label: "Quince plan", ...p })}`);
    expect(await team.notes.get(james, n.id)).toMatchObject({ canChange: false, note: { text: "secret quince" } });
    expect((await team.search(james, "quince")).map((r) => r.kind).sort()).toEqual(["message", "note"]);
    expect((await team.notes.list(james)).find((x) => x.id === n.id)).toMatchObject({ isPrivate: true, isShared: true });
    // To read, not to change, and without what it used to say.
    const update = Y.encodeStateAsUpdate(new Y.Doc());
    await expect(team.notes.push(james, n.id, update)).rejects.toThrow("Only Maria Okonkwo can change it");
    await expect(team.notes.rename(james, n.id, "x")).rejects.toMatchObject({ code: "invalid" });
    await expect(team.notes.remove(james, n.id)).rejects.toMatchObject({ code: "invalid" });
    await expect(team.notes.setPrivate(james, n.id, false)).rejects.toMatchObject({ code: "invalid" });
    expect(await team.notes.versions(james, n.id)).toEqual([]);
    // Nor to pass on.
    const elsewhere = await team.chat.openDm(james, [lena.user.id]);
    await expect(team.shares.share(james, p, elsewhere.id)).rejects.toThrow("Only Maria Okonkwo can decide");
    await expect(team.shares.unshare(james, p, c.id)).rejects.toThrow("Only Maria Okonkwo can decide");
    for (const s of [lena, other]) await expect(team.notes.get(s, n.id)).rejects.toMatchObject(missing);

    await team.chat.leave(james, c.id);
    await expect(team.notes.get(james, n.id)).rejects.toMatchObject(missing);
    await expect(team.notes.pull(james, n.id, 0)).rejects.toMatchObject(missing);
    expect(await team.search(james, "quince")).toEqual([]);
    // Back in the channel, back in the note.
    await team.chat.addMembers(maria, c.id, [james.user.id]);
    expect((await team.notes.get(james, n.id)).note.title).toBe("Quince plan");
    await team.shares.unshare(maria, p, c.id);
    await expect(team.notes.get(james, n.id)).rejects.toMatchObject(missing);
  });

  it("says who can see something, without naming private channels to people outside them", async () => {
    const n = await team.notes.create(maria, { title: "Both", isPrivate: true });
    const p = { kind: "note", id: n.id };
    expect(await team.shares.seenBy(maria, p)).toEqual({ everyone: false, owner: "Maria Okonkwo", mine: true, with: [], more: false, people: [] });
    const [a, b] = [await room("room-a", james), await room("room-b", lena)];
    await team.shares.share(maria, p, a.id);
    await team.shares.share(maria, p, b.id);
    expect(await team.shares.seenBy(james, p)).toMatchObject({ mine: false, with: [{ label: "#room-a", people: ["James Reyes", "Maria Okonkwo"], open: false }], more: true });
    expect(await team.shares.seenBy(maria, p)).toMatchObject({ mine: true, with: [{ label: "#room-a" }, { label: "#room-b" }], more: false, people: [] });
    await expect(team.shares.seenBy(other, p)).rejects.toMatchObject(missing);

    // Shared with everyone and then private again: the old conversations don't come back.
    await team.notes.setPrivate(maria, n.id, false);
    expect(await team.shares.seenBy(james, p)).toEqual({ everyone: true });
    await team.notes.setPrivate(maria, n.id, true);
    await expect(team.notes.get(james, n.id)).rejects.toMatchObject(missing);
  });

  it("shares one mail from a personal mailbox, not the rest of it", async () => {
    const box = await team.mail.addMailbox(maria, { name: "Maria", address: "maria@example.test", shared: false });
    for (const subject of ["Medlar offer", "Medlar secret"]) await team.mail.compose(maria, { mailboxId: box, to: "maria@example.test", subject, text: "medlar" });
    const threads = await team.mail.threads(maria, { view: "sent" });
    const offer = threads.find((t) => t.subject === "Medlar offer")!;
    const p = { kind: "thread", id: offer.id };
    const dm = await team.chat.openDm(maria, [james.user.id]);
    await team.shares.share(maria, p, dm.id);

    expect(await team.mail.thread(james, offer.id)).toMatchObject({ mailbox: { shared: false, mine: false }, messages: [{ text: "medlar" }] });
    expect((await team.search(james, "medlar")).filter((r) => r.kind === "thread").map((r) => r.title)).toEqual(["Medlar offer"]);
    expect((await team.mail.threads(maria, { view: "sent" })).map((t) => [t.subject, t.isShared]).sort()).toEqual([["Medlar offer", true], ["Medlar secret", false]]);
    // Only to read: it isn't James's mailbox.
    expect(await team.mail.threads(james, { view: "sent" })).toEqual([]);
    expect((await team.mail.mailboxes(james)).map((b) => b.id)).toEqual([]);
    await expect(team.mail.setArchived(james, offer.id, true)).rejects.toMatchObject(missing);
    await expect(team.mail.setUnread(james, offer.id, true)).rejects.toMatchObject(missing);
    await expect(team.mail.compose(james, { mailboxId: box, to: "a@b.co", subject: "", text: "x", threadId: offer.id })).rejects.toMatchObject(missing);
    await expect(team.mail.thread(lena, offer.id)).rejects.toMatchObject(missing);
  });

  it("only posts a link to what everyone can see, and refuses what can't be shared", async () => {
    const t = await team.tasks.create(maria, { title: "Open" });
    const c = await room("small", james);
    await team.shares.share(james, { kind: "task", id: t.id }, c.id);
    expect((await team.tasks.get(maria, t.id)).linked.map((l) => l.kind)).toEqual(["message"]);
    expect(await team.shares.seenBy(lena, { kind: "task", id: t.id })).toEqual({ everyone: true });
    expect((await h.pool.query("select 1 from team_shares where entity_id = $1", [t.id])).rows).toEqual([]);
    await expect(team.shares.share(lena, { kind: "task", id: t.id }, c.id)).rejects.toMatchObject(missing);
    await expect(team.shares.share(maria, { kind: "channel", id: c.id }, c.id)).rejects.toMatchObject({ code: "invalid" });
  });

  it("sends live events about a shared note to its readers, and nobody else", async () => {
    const n = await team.notes.create(maria, { title: "Live", isPrivate: true });
    const c = await room("live", james);
    await team.shares.share(maria, { kind: "note", id: n.id }, c.id);
    const bus = createLiveBus(h);
    const got: string[] = [];
    const stop = [await bus.subscribe(james, (e) => e.topic === "notes" && got.push(`james ${e.id}`)), await bus.subscribe(lena, (e) => e.topic === "notes" && got.push(`lena ${e.id}`))];
    await team.notes.rename(maria, n.id, "Livelier");
    await expect.poll(() => got.length, { timeout: 3000 }).toBe(1);
    expect(got).toEqual([`james ${n.id}`]);
    stop.forEach((x) => x());
    await bus.close();
  });

  it("narrows the inbox to what's unread, or to one kind of thing", async () => {
    const t = await team.tasks.create(maria, { title: "Sweep", assigneeId: lena.user.id });
    const n = await team.notes.create(maria, { title: "Broom", text: mentionToken({ label: "Lena", kind: "user", id: lena.user.id }) });
    const kinds = async (q: object) => (await team.inbox.list(lena, q)).map((x) => x.kind);
    expect(await kinds({ show: "tasks" })).toEqual(["task"]);
    expect(await kinds({ show: "notes" })).toEqual(["note"]);
    await team.inbox.markSeen(lena, [{ kind: "note", id: n.id }]);
    expect(await kinds({ show: "notes", unread: true })).toEqual([]);
    expect(await kinds({ unread: true })).toContain("task");
    await team.inbox.setDone(lena, (await team.inbox.list(lena, { show: "tasks" })).map((x) => x.id), true);
    expect((await team.inbox.list(lena, { done: true })).map((x) => x.entityId)).toEqual([t.id]);
  });
});
