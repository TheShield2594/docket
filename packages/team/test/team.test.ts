import { AccessDenied } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createLiveBus, NOTE_FIELD, TeamError } from "../src/server";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;

describe.skipIf(!h)("team apps", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const inboxOf = async (s: typeof maria) => (await team.inbox.list(s)).map((n) => ({ type: n.type, title: n.about.title }));

  describe("tasks", () => {
    it("numbers tasks per workspace, even when made at once", async () => {
      const made = await Promise.all(Array.from({ length: 5 }, (_, i) => team.tasks.create(maria, { title: `n${i}` })));
      expect(made.map((t) => t.number).sort()).toEqual([1, 2, 3, 4, 5]);
      expect((await team.tasks.create(other, { title: "theirs" })).number).toBe(1);
    });

    it("records changes, tells the assignee, and tracks finishing", async () => {
      const t = await team.tasks.create(maria, { title: "Call landlord", assigneeId: james.user.id, dueOn: "2026-12-24" });
      expect(await inboxOf(james)).toContainEqual({ type: "assigned", title: "Call landlord" });
      expect(await inboxOf(maria)).toEqual([]);
      const done = await team.tasks.update(james, t.id, { status: "done" });
      expect(done.finishedAt).toBeInstanceOf(Date);
      expect((await team.tasks.update(james, t.id, { status: "doing" })).finishedAt).toBeNull();
      const { history } = await team.tasks.get(maria, t.id);
      expect(history.map((x) => (x.type === "change" ? x.row.type : ""))).toEqual(["created", "status", "status"]);
    });

    it("refuses bad input, viewers and other workspaces", async () => {
      await expect(team.tasks.create(maria, { title: " " })).rejects.toThrow(TeamError);
      await expect(team.tasks.create(maria, { title: "x", dueOn: "2026-02-30" })).rejects.toThrow("real date");
      await expect(team.tasks.create(maria, { title: "x", assigneeId: other.user.id })).rejects.toThrow("isn't in this workspace");
      await expect(team.tasks.create(lena, { title: "x" })).rejects.toThrow(AccessDenied);
      const t = await team.tasks.create(maria, { title: "mine" });
      await expect(team.tasks.get(other, t.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(team.tasks.update(other, t.id, { title: "x" })).rejects.toMatchObject({ code: "not_found" });
      await expect(team.tasks.remove(james, t.id)).rejects.toThrow(AccessDenied);
    });

    it("links both ways, and drops the link when the text does", async () => {
      const a = await team.tasks.create(maria, { title: "A" });
      const b = await team.tasks.create(maria, { title: "B", body: `after ${mentionToken({ label: "A", kind: "task", id: a.id })}` });
      expect((await team.tasks.get(maria, a.id)).linked.map((l) => l.title)).toEqual(["B"]);
      expect((await team.tasks.get(maria, b.id)).linked.map((l) => l.title)).toEqual(["A"]);
      await team.tasks.update(maria, b.id, { body: "nothing" });
      expect((await team.tasks.get(maria, a.id)).linked).toEqual([]);
    });

    it("repeats from the original anchor and keeps subtasks attached", async () => {
      const parent = await team.tasks.create(maria, { title: "Parent list" });
      const first = await team.tasks.create(maria, { title: "Month end", parentId: parent.id, dueOn: "2026-01-31", repeatRule: "monthly" });
      await team.tasks.update(maria, first.id, { status: "done" }, { today: "2026-01-31" });
      const ids = (await team.tasks.get(maria, parent.id)).subtasks.map((x) => x.id).filter((id) => id !== first.id);
      expect(ids).toHaveLength(1);
      const second = (await team.tasks.get(maria, ids[0]!)).task;
      expect(second).toMatchObject({ dueOn: "2026-02-28", parentTaskId: parent.id, repeatAnchor: "2026-01-31" });
      await team.tasks.update(maria, second.id, { status: "done" }, { today: "2026-02-28" });
      const third = (await team.tasks.get(maria, parent.id)).subtasks.find((x) => x.id !== first.id && x.id !== second.id);
      expect(third).toMatchObject({ dueOn: "2026-03-31", parentTaskId: parent.id, repeatAnchor: "2026-01-31" });
    });

    it("shows a comment's mention as the task it's on", async () => {
      const a = await team.tasks.create(maria, { title: "Target" });
      const b = await team.tasks.create(maria, { title: "Discussed" });
      await team.tasks.comment(lena, b.id, `see ${mentionToken({ label: "Target", kind: "task", id: a.id })}`);
      expect((await team.tasks.get(maria, a.id)).linked.map((l) => l.title)).toEqual(["Discussed"]);
      expect(await inboxOf(maria)).toContainEqual({ type: "comment", title: "Discussed" });
    });
  });

  describe("privacy", () => {
    it("never shows private things through search, links or notifications", async () => {
      const secret = await team.notes.create(maria, { title: "Zebra pay review", text: `ask ${mentionToken({ label: "James", kind: "user", id: james.user.id })}`, isPrivate: true });
      const dm = await team.chat.openDm(maria, [lena.user.id]);
      const task = await team.tasks.create(james, { title: "Open task" });
      const m = await team.chat.post(maria, dm.id, `zebra plan ${mentionToken({ label: "Open task", kind: "task", id: task.id })} ${mentionToken({ label: "James", kind: "user", id: james.user.id })}`);
      const room = await team.chat.createChannel(maria, { name: "zebra-room", isPrivate: true });
      const box = await team.mail.addMailbox(maria, { name: "Maria", address: "maria@example.test", shared: false });
      await team.mail.compose(maria, { mailboxId: box, to: "maria@example.test", subject: "Zebra mail", text: "hello" });
      const [thread] = await team.mail.threads(maria, { view: "sent" });

      expect((await team.search(maria, "zebra")).map((r) => r.kind).sort()).toEqual(["channel", "message", "note", "thread"]);
      expect(await team.search(james, "zebra")).toEqual([]);
      expect((await team.tasks.get(james, task.id)).linked).toEqual([]);
      expect((await team.tasks.get(lena, task.id)).linked.map((l) => l.kind)).toEqual(["message"]);
      expect((await team.inbox.list(james)).filter((n) => n.excerpt.toLowerCase().includes("zebra") || n.about.title.includes("Zebra"))).toEqual([]);

      const missing = { code: "not_found" };
      await expect(team.notes.get(james, secret.id)).rejects.toMatchObject(missing);
      await expect(team.notes.pull(james, secret.id, 0)).rejects.toMatchObject(missing);
      await expect(team.notes.push(james, secret.id, new Uint8Array([0, 0]))).rejects.toMatchObject(missing);
      expect(await team.notes.versions(james, secret.id)).toEqual([]);
      await expect(team.chat.messages(james, dm.id)).rejects.toMatchObject(missing);
      await expect(team.chat.post(james, dm.id, "hi")).rejects.toMatchObject(missing);
      await expect(team.chat.addMembers(james, room.id, [james.user.id])).rejects.toMatchObject(missing);
      await expect(team.chat.react(james, m.id, "👍")).rejects.toMatchObject(missing);
      expect(await team.chat.markRead(james, dm.id, m.id)).toBe(false);
      await expect(team.mail.thread(james, thread!.id)).rejects.toMatchObject(missing);
      await expect(team.mail.compose(james, { mailboxId: box, to: "a@b.co", subject: "", text: "x" })).rejects.toMatchObject(missing);
      await expect(team.tasks.create(james, { title: "from it", from: { kind: "thread", id: thread!.id } })).rejects.toMatchObject(missing);
    });

    it("drops a notification once its note is made private", async () => {
      const n = await team.notes.create(maria, { title: "Rota", text: mentionToken({ label: "James", kind: "user", id: james.user.id }) });
      expect(await inboxOf(james)).toContainEqual({ type: "mention", title: "Rota" });
      await team.notes.setPrivate(maria, n.id, true);
      expect(await inboxOf(james)).not.toContainEqual({ type: "mention", title: "Rota" });
    });
  });

  describe("notes", () => {
    const client = (update: Uint8Array | null) => {
      const doc = new Y.Doc();
      if (update) Y.applyUpdate(doc, update);
      return doc;
    };

    it("merges edits two people make at the same time", async () => {
      const n = await team.notes.create(maria, { title: "Minutes", text: "middle" });
      const start = await team.notes.pull(maria, n.id, 0);
      const [a, b] = [client(start.update), client(start.update)];
      const edit = (doc: Y.Doc, fn: (t: Y.Text) => void) => {
        const before = Y.encodeStateVector(doc);
        fn(doc.getText(NOTE_FIELD));
        return Y.encodeStateAsUpdate(doc, before);
      };
      await Promise.all([team.notes.push(maria, n.id, edit(a, (t) => t.insert(0, "start "))), team.notes.push(james, n.id, edit(b, (t) => t.insert(t.length, " end")))]);
      expect((await team.notes.get(lena, n.id)).note.text).toBe("start middle end");
      Y.applyUpdate(a, (await team.notes.pull(maria, n.id, start.seq)).update!);
      expect(a.getText(NOTE_FIELD).toString()).toBe("start middle end");
      expect(await team.notes.pull(maria, n.id, start.seq + 2)).toEqual({ seq: start.seq + 2, update: null });
    });

    it("compacts without losing anyone who's behind, and restores versions", async () => {
      const n = await team.notes.create(maria, { title: "Long", text: "v1" });
      const behind = await team.notes.pull(maria, n.id, 0);
      const doc = client(behind.update);
      for (let i = 0; i < 105; i++) {
        const before = Y.encodeStateVector(doc);
        doc.getText(NOTE_FIELD).insert(0, ".");
        await team.notes.push(maria, n.id, Y.encodeStateAsUpdate(doc, before));
      }
      const { rows } = await h.pool.query("select count(*)::int n from team_note_updates where note_id = $1", [n.id]);
      expect(rows[0].n).toBeLessThan(20);
      const late = client(behind.update);
      Y.applyUpdate(late, (await team.notes.pull(maria, n.id, behind.seq)).update!);
      expect(late.getText(NOTE_FIELD).toString()).toBe(`${".".repeat(105)}v1`);

      const [version] = await team.notes.versions(maria, n.id);
      expect((await team.notes.version(maria, n.id, version!.id)).text).toBe("v1");
      await team.notes.restore(james, n.id, version!.id);
      expect((await team.notes.get(maria, n.id)).note.text).toBe("v1");
      const texts = await Promise.all((await team.notes.versions(maria, n.id)).map((v) => team.notes.version(maria, n.id, v.id)));
      expect(texts.map((v) => v.text)).toContain(`${".".repeat(105)}v1`);
    });

    it("copies a note or an earlier version, without telling anyone again", async () => {
      const n = await team.notes.create(maria, { title: "Plan", text: `Ask @[James](user:${james.user.id})` });
      const [first] = await (async () => {
        const doc = client((await team.notes.pull(maria, n.id, 0)).update);
        doc.getText(NOTE_FIELD).insert(0, "Later. ");
        await team.notes.push(maria, n.id, Y.encodeStateAsUpdate(doc));
        return team.notes.versions(maria, n.id);
      })();
      const told = async () => (await team.inbox.list(james)).length;
      const before = await told();
      const old = await team.notes.duplicate(james, n.id, first!.id);
      expect((await team.notes.get(maria, old.id)).note).toMatchObject({ title: "Plan (copy)", text: `Ask @[James](user:${james.user.id})`, createdBy: james.user.id });
      const now = await team.notes.duplicate(maria, n.id);
      expect((await team.notes.get(james, now.id)).note.text).toMatch(/^Later\. Ask/);
      expect((await team.notes.get(maria, n.id)).note.text).toMatch(/^Later/);
      expect(await told()).toBe(before);
      await expect(team.notes.duplicate(lena, n.id)).rejects.toThrow(AccessDenied);
      await expect(team.notes.duplicate(maria, now.id, first!.id)).rejects.toMatchObject({ code: "not_found" });
    });

    it("keeps a private note's versions and copies private", async () => {
      const n = await team.notes.create(maria, { title: "Secret", text: "one", isPrivate: true });
      const doc = client((await team.notes.pull(maria, n.id, 0)).update);
      doc.getText(NOTE_FIELD).insert(0, "two ");
      await team.notes.push(maria, n.id, Y.encodeStateAsUpdate(doc));
      const [v] = await team.notes.versions(maria, n.id);
      await expect(team.notes.version(james, n.id, v!.id)).rejects.toMatchObject({ code: "not_found" });
      await expect(team.notes.duplicate(james, n.id)).rejects.toMatchObject({ code: "not_found" });
      const copy = await team.notes.duplicate(maria, n.id, v!.id);
      expect(copy.isPrivate).toBe(true);
      await expect(team.notes.get(james, copy.id)).rejects.toMatchObject({ code: "not_found" });
    });

    it("refuses rubbish and viewers", async () => {
      const n = await team.notes.create(maria, { title: "x" });
      await expect(team.notes.push(maria, n.id, new Uint8Array([255, 255, 255, 1]))).rejects.toMatchObject({ code: "invalid" });
      await expect(team.notes.push(lena, n.id, new Uint8Array([0, 0]))).rejects.toThrow(AccessDenied);
    });
  });

  describe("chat", () => {
    it("counts unread, threads replies and notifies once per thread", async () => {
      const c = await team.chat.createChannel(maria, { name: "General Chat", memberIds: [james.user.id] });
      expect(c.name).toBe("general-chat");
      const root = await team.chat.post(maria, c.id, "morning");
      const view = async (s: typeof maria) => (await team.chat.channels(s)).find((x) => x.id === c.id)!;
      expect(await view(james)).toMatchObject({ unread: 1, joined: true });
      expect(await view(maria)).toMatchObject({ unread: 0 });
      expect(await view(lena)).toMatchObject({ unread: 0, joined: false });
      const r1 = await team.chat.post(james, c.id, "hi", root.id);
      const r2 = await team.chat.post(lena, c.id, "hello", r1.id);
      expect(r2.parentId).toBe(root.id);
      await team.chat.post(james, c.id, "third", root.id);
      const { messages } = await team.chat.messages(maria, c.id);
      expect(messages[0]).toMatchObject({ replyCount: 3 });
      expect(messages[0]!.replies.map((r) => r.body)).toEqual(["hi", "hello"]);
      expect((await team.inbox.list(maria)).filter((n) => n.entityId === root.id)).toHaveLength(1);
      expect(await team.chat.markRead(james, c.id, root.id)).toBe(true);
      // Lena's reply, in a thread he's in too.
      expect((await view(james)).unread).toBe(1);
      expect(await team.chat.markRead(james, c.id, (await team.chat.messages(james, c.id)).latest!)).toBe(true);
      expect((await view(james)).unread).toBe(0);
    });

    it("reuses a direct conversation and clears it from the inbox once read", async () => {
      const a = await team.chat.openDm(maria, [james.user.id]);
      expect((await team.chat.openDm(james, [maria.user.id])).id).toBe(a.id);
      await team.chat.post(maria, a.id, "one");
      await team.chat.post(maria, a.id, "two");
      const dms = (await team.inbox.list(james)).filter((n) => n.type === "dm");
      expect(dms).toMatchObject([{ excerpt: "two", about: { title: "Maria Okonkwo" } }]);
      await team.inbox.markSeen(james, [{ kind: "channel", id: a.id }]);
      expect((await team.inbox.list(james)).filter((n) => n.type === "dm")).toEqual([]);
    });

    it("only lets authors edit, and erases deleted text", async () => {
      const c = await team.chat.createChannel(maria, { name: "edits" });
      const m = await team.chat.post(james, c.id, "typo");
      await expect(team.chat.edit(maria, m.id, "x")).rejects.toMatchObject({ code: "invalid" });
      await expect(team.chat.remove(lena, m.id)).rejects.toThrow(AccessDenied);
      await team.chat.react(lena, m.id, "👍");
      await team.chat.react(maria, m.id, "👍");
      await team.chat.react(lena, m.id, "👍");
      expect((await team.chat.messages(maria, c.id)).messages[0]!.reactions).toMatchObject([{ emoji: "👍", count: 1, mine: true }]);
      await team.chat.remove(maria, m.id);
      const { rows } = await h.pool.query("select body from team_messages where id = $1", [m.id]);
      expect(rows).toEqual([{ body: "" }]);
      await expect(team.chat.createChannel(maria, { name: "#Edits" })).rejects.toMatchObject({ code: "conflict" });
    });

    it("pages back through older messages", async () => {
      const c = await team.chat.createChannel(maria, { name: "long" });
      for (let i = 0; i < 55; i++) await team.chat.post(maria, c.id, String(i));
      const newest = await team.chat.messages(maria, c.id);
      expect([newest.messages.length, newest.more]).toEqual([50, true]);
      const older = await team.chat.messages(maria, c.id, newest.messages[0]!.id);
      expect([older.messages.map((m) => m.body), older.more]).toEqual([["0", "1", "2", "3", "4"], false]);
    });
  });

  describe("inbox", () => {
    it("keeps a snoozed completed notification visible in Done", async () => {
      const t = await team.tasks.create(maria, { title: "Snooze done", assigneeId: lena.user.id });
      const [n] = (await team.inbox.list(lena, { show: "tasks" })).filter((x) => x.entityId === t.id);
      await team.inbox.setDone(lena, [n!.id], true);
      await team.inbox.snooze(lena, [n!.id], new Date(Date.now() + 86_400_000));
      expect((await team.inbox.list(lena, { done: true, show: "tasks" })).map((x) => x.id)).toContain(n!.id);
      expect((await team.inbox.list(lena, { show: "tasks" })).map((x) => x.id)).not.toContain(n!.id);
    });

    it("marks done and back, and a repeat brings it back", async () => {
      const t = await team.tasks.create(maria, { title: "Ping" });
      const ping = mentionToken({ label: "Lena", kind: "user", id: lena.user.id });
      await team.tasks.comment(maria, t.id, ping);
      const find = async () => (await team.inbox.list(lena)).filter((n) => n.entityId === t.id);
      const [n] = await find();
      await team.inbox.setDone(james, [n!.id], true);
      expect(await find()).toHaveLength(1);
      await team.inbox.setDone(lena, [n!.id], true);
      expect(await find()).toHaveLength(0);
      await team.tasks.comment(maria, t.id, ping);
      expect(await find()).toHaveLength(1);
      await team.inbox.setDone(lena, [n!.id], false);
      expect(await find()).toHaveLength(1);
    });
  });

  describe("contacts and events", () => {
    it("keeps addresses unique per workspace", async () => {
      const c = await team.contacts.create(maria, { name: "Ada", email: "ADA@x.org " });
      expect(c.email).toBe("ada@x.org");
      await expect(team.contacts.create(james, { name: "Ada 2", email: "ada@x.org" })).rejects.toMatchObject({ code: "conflict" });
      await team.contacts.create(other, { name: "Ada", email: "ada@x.org" });
      await team.contacts.create(maria, { name: "No mail" });
      await team.contacts.create(maria, { name: "No mail either" });
      await team.contacts.update(james, c.id, { stage: "active", ownerId: james.user.id });
      expect((await team.contacts.byEmail(maria, ["Ada@X.org"])).get("ada@x.org")).toMatchObject({ stage: "active" });
      await expect(team.contacts.get(other, c.id)).rejects.toMatchObject({ code: "not_found" });
    });

    it("finds overlapping events and invites people", async () => {
      const at = (x: string) => new Date(x);
      const e = await team.events.create(maria, { title: "Overnight", startsAt: at("2027-01-01T22:00Z"), endsAt: at("2027-01-02T02:00Z"), attendees: [james.user.id] });
      expect((await team.events.between(james, at("2027-01-02T00:00Z"), at("2027-01-03T00:00Z"))).map((x) => x.id)).toEqual([e.id]);
      expect(await team.events.between(other, at("2027-01-01T00:00Z"), at("2027-01-03T00:00Z"))).toEqual([]);
      expect(await inboxOf(james)).toContainEqual({ type: "invited", title: "Overnight" });
      await expect(team.events.create(maria, { title: "x", startsAt: at("2027-01-02T00:00Z"), endsAt: at("2027-01-01T00:00Z") })).rejects.toThrow("end after it starts");
    });
  });

  it("sends live events only to people who may see them", async () => {
    const bus = createLiveBus(h);
    const got: string[] = [];
    const stop = [await bus.subscribe(james, (e) => got.push(`james ${e.topic} ${e.id ?? ""}`)), await bus.subscribe(lena, (e) => got.push(`lena ${e.topic} ${e.id ?? ""}`)), await bus.subscribe(other, (e) => got.push(`other ${e.topic}`))];
    const dm = await team.chat.openDm(maria, [lena.user.id]);
    await team.chat.post(maria, dm.id, "psst");
    const t = await team.tasks.create(maria, { title: "all" });
    await expect.poll(() => got.length, { timeout: 3000 }).toBeGreaterThanOrEqual(4);
    expect(got).toContain(`lena chat ${dm.id}`);
    expect(got).toContain(`james tasks ${t.id}`);
    expect(got.filter((g) => g.includes(dm.id))).toHaveLength(1);
    expect(got.some((g) => g.startsWith("other"))).toBe(false);
    stop.forEach((s) => s());
    await bus.close();
  });
});
