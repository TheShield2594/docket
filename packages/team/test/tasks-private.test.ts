import { afterAll, describe, expect, it } from "vitest";
import { hidden } from "../src/server/assistant/tools";
import { createLiveBus } from "../src/server/live";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;

describe.skipIf(!h)("private tasks", () => {
  afterAll(() => h?.drop());
  // Maria is an admin, James an editor.
  const { team, maria, james, lena } = h ?? ({} as Setup);
  const day = "2030-05-06";
  const gone = { code: "not_found" };
  const titles = (list: { title: string }[]) => list.map((t) => t.title).sort();

  it("are nowhere to be seen for anyone else, admins too", async () => {
    const project = await team.tasks.createProject(maria, "Home");
    const label = "Presents";
    const gift = await team.tasks.create(james, { title: "Buy the zephyr gift", body: "In blue", dueOn: day, projectId: project.id, isPrivate: true });
    await team.tasks.addLabel(james, gift.id, label);
    const open = await team.tasks.create(james, { title: "Order zephyr bins", dueOn: day, projectId: project.id });

    for (const who of [maria, lena]) {
      expect(titles(await team.tasks.list(who, { q: "zephyr" }))).toEqual(["Order zephyr bins"]);
      expect(titles(await team.tasks.due(who, day, "2030-05-07"))).toEqual(["Order zephyr bins"]);
      expect(titles(await team.tasks.some(who, [gift.id, open.id]))).toEqual(["Order zephyr bins"]);
      expect(titles(await team.tasks.everything(who))).not.toContain("Buy the zephyr gift");
      expect(titles(await team.search(who, "zephyr"))).toEqual(["Order zephyr bins"]);
      expect(await team.search(who, `T-${gift.number}`)).toEqual([]);
      expect((await team.tasks.projects(who)).find((p) => p.id === project.id)!.open).toBe(1);
      expect((await team.tasks.labels(who)).find((l) => l.name === label)!.open).toBe(0);
      expect((await team.resolve(who, [{ kind: "task", id: gift.id }])).size).toBe(0);
      await expect(team.tasks.get(who, gift.id)).rejects.toMatchObject(gone);
      await expect(team.tasks.comment(who, gift.id, "What's this?")).rejects.toMatchObject(gone);
      await expect(team.github.ofTask(who, gift.id)).rejects.toMatchObject(gone);
      await expect(team.tasks.startFocus(who, gift.id)).rejects.toMatchObject(gone);
      await expect(team.day.plan(who, [{ kind: "task", id: gift.id }], day)).rejects.toMatchObject(gone);
    }
    for (const run of [
      () => team.tasks.update(maria, gift.id, { title: "x" }),
      () => team.tasks.place(maria, gift.id, null),
      () => team.tasks.remove(maria, gift.id),
      () => team.tasks.setPrivate(maria, gift.id, false),
      () => team.tasks.addLabel(maria, gift.id, "x"),
      () => team.tasks.addReminder(maria, gift.id, 0),
      () => team.tasks.removeReminder(maria, gift.id, "x"),
      () => team.github.attach(maria, gift.id, "https://github.com/a/b/pull/1"),
      () => team.github.detach(maria, gift.id, "a/b/1"),
      () => team.files.upload(maria, { name: "a.txt", bytes: new TextEncoder().encode("a"), taskId: gift.id }),
    ])
      await expect(run()).rejects.toMatchObject(gone);

    expect(titles(await team.tasks.list(james, { q: "zephyr" }))).toEqual(["Buy the zephyr gift", "Order zephyr bins"]);
    expect((await team.tasks.projects(james)).find((p) => p.id === project.id)!.open).toBe(2);
    expect(titles(await team.tasks.dueFor(james, day))).toEqual(["Buy the zephyr gift", "Order zephyr bins"]);
    // The assistant is told it's private, so it's left out where an admin says so.
    expect(hidden((await team.resolve(james, [{ kind: "task", id: gift.id }])).get(`task:${gift.id}`)!, { excludeMail: false, excludePrivate: true, excludeResponses: false })).toBe(true);
  });

  it("don't show where they point, and tell nobody they name", async () => {
    const note = await team.notes.create(maria, { title: "Ideas" });
    const at = mentionToken({ label: "Maria", kind: "user", id: maria.user.id });
    const t = await team.tasks.create(james, { title: "Surprise", body: `For ${at}, see ${mentionToken({ label: "Ideas", kind: "note", id: note.id })}`, isPrivate: true });
    await team.tasks.comment(james, t.id, `${at} mustn't know`);
    expect((await team.notes.get(maria, note.id)).linked).toEqual([]);
    expect((await team.notes.get(james, note.id)).linked.map((l) => l.title)).toEqual(["Surprise"]);
    expect((await team.inbox.list(maria)).filter((n) => n.about.id === t.id)).toEqual([]);
  });

  it("are only for whoever made them to do", async () => {
    await expect(team.tasks.create(james, { title: "x", assigneeId: maria.user.id, isPrivate: true })).rejects.toThrow("someone else's to do");
    const t = await team.tasks.create(james, { title: "Mine", assigneeId: james.user.id, isPrivate: true });
    await expect(team.tasks.update(james, t.id, { assigneeId: maria.user.id })).rejects.toThrow("someone else's to do");
    await expect(team.shares.share(james, { kind: "task", id: t.id }, "x")).rejects.toThrow("Only you can see this");
    const given = await team.tasks.create(james, { title: "Given", assigneeId: maria.user.id });
    await expect(team.tasks.setPrivate(james, given.id, true)).rejects.toThrow("has this task");
    await expect(team.tasks.setPrivate(maria, given.id, true)).rejects.toThrow("Only the person who made a task");
  });

  it("take what's inside them along, and open with it only when asked", async () => {
    const list = await team.tasks.create(james, { title: "Party" });
    const cake = await team.tasks.create(james, { title: "Cake", parentId: list.id });
    const [candles] = await team.tasks.addSubtasks(james, cake.id, ["Candles"]);
    const seen = async (who = maria) => (await team.tasks.some(who, [list.id, cake.id, candles!.id])).length;
    const theirs = await team.tasks.create(maria, { title: "Hers", parentId: list.id });
    await expect(team.tasks.setPrivate(james, list.id, true)).rejects.toThrow("one of its subtasks");
    await team.tasks.remove(maria, theirs.id);
    await team.tasks.setPrivate(james, list.id, true);
    expect([await seen(), await seen(james)]).toEqual([0, 3]);
    expect((await team.tasks.create(james, { title: "Balloons", parentId: list.id })).isPrivate).toBe(true);
    await expect(team.tasks.create(james, { title: "x", parentId: list.id, isPrivate: false })).rejects.toThrow("it's private too");
    await expect(team.tasks.create(maria, { title: "x", parentId: list.id })).rejects.toThrow("parent");
    await expect(team.tasks.setPrivate(james, cake.id, false)).rejects.toThrow("Open that one first");
    const open = await team.tasks.create(james, { title: "Open" });
    await expect(team.tasks.update(james, open.id, { parentId: list.id })).rejects.toThrow("Make this one private first");
    await team.tasks.setPrivate(james, list.id, false);
    expect(await seen()).toBe(1);
    expect((await team.tasks.get(maria, list.id)).task.subtaskTotal).toBe(0);
    await team.tasks.setPrivate(james, list.id, true);
    await team.tasks.setPrivate(james, list.id, false, true);
    expect(await seen()).toBe(3);
  });

  it("aren't opened, mentioned or lost by whoever has the task around them", async () => {
    const list = await team.tasks.create(james, { title: "Trip" });
    const hers = await team.tasks.create(maria, { title: "Surprise dinner", parentId: list.id, isPrivate: true });
    const { file } = await team.files.upload(maria, { name: "menu.txt", bytes: new TextEncoder().encode("menu"), taskId: hers.id });
    const james_sees = async () => (await team.resolve(james, [{ kind: "task", id: hers.id }, { kind: "file", id: file.id }])).size;
    await team.tasks.setPrivate(james, list.id, false, true);
    expect(await james_sees()).toBe(0);
    await team.tasks.setPrivate(james, list.id, true);
    expect((await team.tasks.get(maria, hers.id)).task).toMatchObject({ isPrivate: true, parentTaskId: null });
    await team.tasks.setPrivate(james, list.id, false, true);
    expect(await james_sees()).toBe(0);
    await team.tasks.setPrivate(maria, hers.id, false);
    expect(await james_sees()).toBe(2);
  });

  it("can be left out of lists and counts for their owner too", async () => {
    const p = await team.tasks.createProject(james, "Counted");
    await team.tasks.create(james, { title: "Hidden", projectId: p.id, assigneeId: james.user.id, isPrivate: true });
    await team.tasks.create(james, { title: "Shown", projectId: p.id, assigneeId: james.user.id });
    expect(titles(await team.tasks.list(james, { projectId: p.id, onlyOpen: true }))).toEqual(["Shown"]);
    const open = async (only?: boolean) => (await team.tasks.projects(james, only)).find((x) => x.id === p.id)!.open;
    expect([await open(), await open(true)]).toEqual([2, 1]);
  });

  it("stay private when they repeat", async () => {
    const t = await team.tasks.create(james, { title: "Therapy", dueOn: day, repeatRule: "weekly", isPrivate: true });
    await team.tasks.update(james, t.id, { status: "done" }, { today: day });
    expect((await team.tasks.list(james, { q: "Therapy" })).map((x) => [x.dueOn, x.isPrivate])).toEqual([["2030-05-13", true]]);
    expect(await team.tasks.list(maria, { q: "Therapy", finished: true })).toEqual([]);
  });

  it("keep their files, which open with them", async () => {
    const file = async (home: object) => (await team.files.upload(james, { name: "ring.txt", bytes: new TextEncoder().encode("ring"), ...home })).file;
    const see = async (id: string) => (await team.resolve(maria, [{ kind: "file", id }])).size;
    const [staged, separate] = [await file({ home: "private" }), await file({ home: "private" })];
    const link = (f: { id: string }) => mentionToken({ label: "ring", kind: "file", id: f.id });
    const t = await team.tasks.create(james, { title: "Ring", body: `${link(staged)} ${link(separate)}`, uploads: [staged.id], isPrivate: true });
    const added = await file({ taskId: t.id });
    expect([await see(staged.id), await see(added.id), await see(separate.id)]).toEqual([0, 0, 0]);
    await team.tasks.setPrivate(james, t.id, false);
    // One that was only mentioned is still its owner's.
    expect([await see(staged.id), await see(added.id), await see(separate.id)]).toEqual([1, 1, 0]);
    await team.tasks.setPrivate(james, t.id, true);
    expect([await see(staged.id), await see(added.id)]).toEqual([0, 0]);
    const plain = await file({ home: "private" });
    await team.tasks.create(james, { title: "Open", body: link(plain), uploads: [plain.id, separate.id] });
    expect([await see(plain.id), await see(separate.id)]).toEqual([1, 0]);
  });

  it("leave everyone's plans, favourites and focus once made private", async () => {
    const t = await team.tasks.create(james, { title: "Was open" });
    await team.day.plan(maria, [{ kind: "task", id: t.id }], day);
    await team.favourites.set(maria, { kind: "task", id: t.id }, true).catch(() => undefined);
    await team.tasks.startFocus(maria, t.id);
    await team.tasks.setPrivate(james, t.id, true);
    const plan = await team.day.get(maria, day);
    expect([...plan.day, ...plan.evening, ...plan.left].filter((p) => p.id === t.id)).toEqual([]);
    expect(await team.tasks.focusing(maria)).toBeNull();
  });

  it("only tell their owner of changes", async () => {
    const bus = createLiveBus(h);
    const got: string[] = [];
    const stop = [await bus.subscribe(james, (e) => e.topic === "tasks" && got.push("james")), await bus.subscribe(maria, (e) => e.topic === "tasks" && got.push("maria"))];
    const t = await team.tasks.create(james, { title: "Hush", dueOn: day, isPrivate: true });
    await team.tasks.update(james, t.id, { title: "Hush now" });
    await team.tasks.comment(james, t.id, "Quietly");
    await team.tasks.addReminder(james, t.id, 0);
    await team.tasks.remove(james, t.id);
    await expect.poll(() => got.length, { timeout: 3000 }).toBe(5);
    await new Promise((r) => setTimeout(r, 200));
    expect(got).toEqual(Array(5).fill("james"));
    stop.forEach((x) => x());
    await bus.close();
  });
});
