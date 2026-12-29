import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanRules, INBOX_SOURCES, NO_RULES, reachesInbox } from "../src/notices";
import type { InboxItem } from "../src/server";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

describe("what reaches an inbox", () => {
  it("is everything until someone says otherwise", () => {
    expect(reachesInbox(NO_RULES, "mail", "thread")).toBe(true);
  });
  it("leaves out a type wherever it's from, and a source whatever happened there", () => {
    const rules = cleanRules({ offTypes: ["comment"], offSources: ["chat"], pinned: [] });
    expect(reachesInbox(rules, "comment", "task")).toBe(false);
    expect(reachesInbox(rules, "assigned", "task")).toBe(true);
    for (const kind of INBOX_SOURCES.chat) expect(reachesInbox(rules, "mention", kind)).toBe(false);
  });
  it("keeps only what's known, and doesn't pin what never arrives", () => {
    expect(cleanRules({ offTypes: ["mail", "nonsense", "mail"], offSources: ["toString", "tasks"], pinned: ["mail", "dm"] })).toEqual({ offTypes: ["mail"], offSources: ["tasks"], pinned: ["dm"] });
  });
});

const h = await setup();
describe.skipIf(!h)("the inbox", () => {
  const { team, maria, james, lena, other } = (h ?? {}) as Setup;
  afterAll(() => h?.drop());

  const given = async (title: string, to = james) => (await team.tasks.create(maria, { title, assigneeId: to.user.id })).id;
  const about = async (id: string, s = james, q = {}): Promise<InboxItem | undefined> => (await team.inbox.list(s, q)).find((n) => n.entityId === id);
  const state = (n: InboxItem | undefined) => n && [n.readAt, n.doneAt, n.snoozedUntilAt];
  let ids: string[] = [];
  beforeAll(async () => {
    ids = [await given("Order the chairs"), await given("Paint the hall"), await given("Call the plumber")];
  });

  it("undoes done, read and snooze, for several at once, exactly", async () => {
    const [a, b, c] = (await Promise.all(ids.map((id) => about(id)))) as [InboxItem, InboxItem, InboxItem];
    const until = new Date(Date.now() + 3_600_000);
    await team.inbox.setRead(james, [b.id], true);
    await team.inbox.snooze(james, [c.id], until);
    const read = (await about(ids[1]!))!.readAt!;
    const all = [a.id, b.id, c.id];

    const undo = await team.inbox.setDone(james, all, true);
    expect(await team.inbox.list(james)).toEqual([]);
    await team.inbox.restore(james, undo);
    expect(state(await about(ids[0]!))).toEqual([null, null, null]);
    expect(state(await about(ids[1]!))).toEqual([read, null, null]);
    expect(state(await about(ids[2]!, james, { snoozed: true }))).toEqual([null, null, until]);

    for (const change of [() => team.inbox.setRead(james, all, true), () => team.inbox.setRead(james, all, false), () => team.inbox.snooze(james, all, new Date(Date.now() + 7_200_000)), () => team.inbox.unsnooze(james, all)]) {
      await team.inbox.restore(james, await change());
      expect(state(await about(ids[0]!))).toEqual([null, null, null]);
      expect(state(await about(ids[1]!))).toEqual([read, null, null]);
      expect(state(await about(ids[2]!, james, { snoozed: true }))).toEqual([null, null, until]);
    }
    await team.inbox.unsnooze(james, [c.id]);
  });

  it("puts back what was done, too", async () => {
    const n = (await about(ids[0]!))!;
    await team.inbox.setDone(james, [n.id], true);
    const done = (await about(ids[0]!, james, { done: true }))!;
    const undo = await team.inbox.setDone(james, [n.id], false);
    expect(await about(ids[0]!)).toBeDefined();
    await team.inbox.restore(james, undo);
    expect(state(await about(ids[0]!, james, { done: true }))).toEqual(state(done));
    await team.inbox.setDone(james, [n.id], false);
  });

  it("doesn't undo news that came meanwhile", async () => {
    const n = (await about(ids[1]!))!;
    const undo = await team.inbox.setDone(james, [n.id], true);
    await team.tasks.update(maria, ids[1]!, { assigneeId: "" });
    await team.tasks.update(maria, ids[1]!, { assigneeId: james.user.id });
    const newer = (await about(ids[1]!))!;
    expect(newer.id).not.toBe(n.id);
    await team.inbox.restore(james, undo);
    expect((await team.inbox.list(james)).filter((x) => x.entityId === ids[1]).map((x) => x.id)).toEqual([newer.id]);

    const marked = await team.inbox.setRead(james, [newer.id], false);
    await team.inbox.setRead(james, [newer.id], true);
    await team.tasks.update(maria, ids[1]!, { assigneeId: "" });
    await team.tasks.update(maria, ids[1]!, { assigneeId: james.user.id });
    await team.inbox.restore(james, marked.map((m) => ({ ...m, readAt: new Date() })));
    expect((await about(ids[1]!))!.readAt).toBeNull();
  });

  it("doesn't undo what was done since, such as reading it", async () => {
    const n = (await about(ids[2]!))!;
    await team.inbox.setRead(james, [n.id], false);
    const undo = await team.inbox.snooze(james, [n.id], new Date(Date.now() + 3_600_000));
    await team.inbox.setRead(james, [n.id], true);
    await team.inbox.restore(james, undo);
    const now = (await about(ids[2]!))!;
    expect(now.snoozedUntilAt).toBeNull();
    expect(now.readAt).not.toBeNull();
    await team.inbox.setRead(james, [n.id], false);
  });

  it("only changes and shows someone's own", async () => {
    const n = (await about(ids[2]!))!;
    for (const s of [lena, other]) {
      expect(await team.inbox.setDone(s, [n.id], true)).toEqual([]);
      expect(await team.inbox.get(s, n.id)).toBeNull();
      await team.inbox.restore(s, [{ id: n.id, createdAt: n.createdAt, readAt: null, doneAt: new Date(), snoozedUntilAt: null }]);
    }
    expect((await about(ids[2]!))!.doneAt).toBeNull();
    await expect(team.inbox.restore(james, [{ id: n.id, createdAt: n.createdAt, readAt: "soon" as never, doneAt: null, snoozedUntilAt: null }])).rejects.toThrow("can't be undone");
  });

  it("has nothing to preview once the record is out of reach", async () => {
    const note = await team.notes.create(maria, { title: "Budget", text: `For ${mentionToken({ label: "James", kind: "user", id: james.user.id })}` });
    const n = (await about(note.id))!;
    expect((await team.inbox.get(james, n.id))!.about.title).toBe("Budget");
    await team.notes.setPrivate(maria, note.id, true);
    expect(await team.inbox.get(james, n.id)).toBeNull();
    await team.notes.setPrivate(maria, note.id, false);
    await team.inbox.setDone(james, [n.id], true);
  });

  it("finds by title, excerpt and who did it", async () => {
    const found = async (q: string) => (await team.inbox.list(james, { q })).map((n) => n.about.title);
    expect(await found("PLUMBER")).toEqual(["Call the plumber"]);
    expect(await found("maria chairs")).toEqual(["Order the chairs"]);
    expect(await found("chairs plumber")).toEqual([]);
    expect(await found("  ")).toHaveLength(3);
  });

  it("keeps out the types and sources someone turned off, old ones as well as new", async () => {
    const before = await team.inbox.unread(james);
    await team.inbox.saveRules(james, { offTypes: ["assigned"], offSources: [], pinned: ["dm"] });
    expect(await team.inbox.list(james)).toEqual([]);
    expect(await team.inbox.unread(james)).toBe(0);
    const missed = await given("Not for the inbox");
    expect(await team.inbox.rules(james)).toEqual({ offTypes: ["assigned"], offSources: [], pinned: ["dm"] });
    // Only for James.
    const hers = await given("For Lena", lena);
    expect(await about(hers, lena)).toBeDefined();

    await team.inbox.saveRules(james, { offTypes: [], offSources: ["tasks"], pinned: [] });
    expect(await team.inbox.list(james)).toEqual([]);
    await team.inbox.saveRules(james, { offTypes: [], offSources: [], pinned: [] });
    expect(await team.inbox.unread(james)).toBe(before);
    expect(await about(missed)).toBeUndefined();
  });

  it("puts pinned types first", async () => {
    const dm = await team.chat.openDm(maria, [james.user.id]);
    await team.chat.post(maria, dm.id, "Are you there?");
    await given("Later than the message");
    expect((await team.inbox.list(james))[0]!.type).toBe("assigned");
    await team.inbox.saveRules(james, { offTypes: [], offSources: [], pinned: ["dm"] });
    const list = await team.inbox.list(james);
    expect(list.map((n) => n.pinned)).toEqual([true, ...list.slice(1).map(() => false)]);
    expect(list[0]!.type).toBe("dm");
  });
});
