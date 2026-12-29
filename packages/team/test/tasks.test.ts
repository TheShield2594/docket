import { AccessDenied } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import { mentionToken } from "../src/text";
import { cleanTaskView, groupTasks, sameTaskView, taskHref, taskViewFrom } from "../src/tasks";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;

describe("task views", () => {
  it("survives the address bar, and drops what makes no sense", () => {
    const view = cleanTaskView({ layout: "board", assignee: "me", projectId: "prj_1", priority: 2, due: "week", q: " paint ", finished: true, sort: "due", group: "project" });
    const params = Object.fromEntries(new URL(taskHref(view, "tvw_1"), "http://x").searchParams);
    expect(params.saved).toBe("tvw_1");
    expect(taskViewFrom(params)).toEqual(view);
    expect(cleanTaskView({ layout: "wall", status: "nope", priority: "9", due: 4, sort: "constructor", group: "toString", q: 3 })).toEqual({ layout: "list", sort: "priority", group: "none" });
    expect(cleanTaskView({ layout: "board" }).group).toBe("status");
    expect(taskViewFrom({ saved: "tvw_1" })).toBeUndefined();
    expect(sameTaskView(view, { ...view })).toBe(true);
    expect(sameTaskView(view, { ...view, sort: "title" })).toBe(false);
  });

  it("groups in a sensible order, with nobody's last", () => {
    const task = (projectId: string | null, priority: number) => ({ status: "todo" as const, priority, projectId, projectName: projectId, assigneeId: null, assigneeName: null });
    const items = [task(null, 0), task("b", 3), task("a", 1), task("b", 0)];
    expect(groupTasks(items, "project").map((g) => [g.label, g.items.length])).toEqual([["a", 1], ["b", 2], ["No project", 1]]);
    expect(groupTasks(items, "priority").map((g) => g.label)).toEqual(["Urgent", "Low", "None"]);
    expect(groupTasks(items, "status", { statuses: ["todo", "doing"] }).map((g) => [g.key, g.items.length])).toEqual([["todo", 4], ["doing", 0]]);
  });
});

describe.skipIf(!h)("tasks from elsewhere, and saved views", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const kinds = (l: { kind: string; title: string }[]) => l.map((x) => `${x.kind} ${x.title}`);

  it("makes a linked task from a message in one step", async () => {
    const c = await team.chat.createChannel(maria, { name: "kitchen" });
    const m = await team.chat.post(maria, c.id, `The tap drips, ${mentionToken({ label: "James", kind: "user", id: james.user.id })}`);
    const before = (await team.inbox.list(james)).length;
    const t = await team.tasks.createFrom(james, { kind: "message", id: m.id });
    expect(t).toMatchObject({ title: "The tap drips, @James", status: "todo" });
    expect(t.body).toBe("Maria Okonkwo in #kitchen:\n\n> The tap drips, James");
    expect(kinds((await team.tasks.get(maria, t.id)).linked)).toEqual(["message The tap drips, @James"]);
    expect((await team.chat.messages(maria, c.id)).messages[0]!.tasks).toMatchObject([{ id: t.id, status: "todo", done: false }]);
    await team.tasks.update(maria, t.id, { status: "done" });
    expect((await team.chat.messages(maria, c.id)).messages[0]!.tasks).toMatchObject([{ status: "done", done: true }]);
    // Quoting someone doesn't mention people a second time.
    expect(await team.inbox.list(james)).toHaveLength(before);
    await expect(team.tasks.createFrom(lena, { kind: "message", id: m.id })).rejects.toThrow(AccessDenied);
  });

  it("makes a linked task from a mail, quoting only what was new in it", async () => {
    const box = await team.mail.addMailbox(maria, { name: "Front desk", address: "desk@example.test", shared: true });
    await team.mail.compose(maria, { mailboxId: box, to: "desk@example.test", subject: "Boiler", text: "It's cold.\n\nOn Tue, 1 Dec 2026, Ann wrote:\n> old words" });
    const [thread] = await team.mail.threads(maria, { view: "sent" });
    const t = await team.tasks.createFrom(james, { kind: "thread", id: thread!.id });
    expect(t.title).toBe("Boiler");
    expect(t.body).toContain("> It's cold.");
    expect(t.body).not.toContain("old words");
    expect(kinds((await team.mail.thread(maria, thread!.id)).linked)).toEqual(["task Boiler"]);
    expect(kinds((await team.tasks.get(maria, t.id)).linked)).toEqual(["thread Boiler"]);
  });

  it("makes a private task of something private, until it's opened", async () => {
    const dm = await team.chat.openDm(maria, [lena.user.id]);
    const m = await team.chat.post(maria, dm.id, "Between us");
    const from = { kind: "message", id: m.id };
    await expect(team.tasks.createFrom(james, from)).rejects.toMatchObject({ code: "not_found" });
    const t = await team.tasks.createFrom(maria, from);
    await expect(team.tasks.get(lena, t.id)).rejects.toMatchObject({ code: "not_found" });
    await team.tasks.setPrivate(maria, t.id, false);
    // The task is open to all, but the way back is only for people in the conversation.
    expect((await team.tasks.get(james, t.id)).linked).toEqual([]);
    expect((await team.tasks.get(lena, t.id)).linked).toHaveLength(1);
  });

  it("says how a task is going wherever it's pointed at", async () => {
    const t = await team.tasks.create(maria, { title: "Paint", status: "doing" });
    expect((await team.resolve(maria, [{ kind: "task", id: t.id }])).get(`task:${t.id}`)).toMatchObject({ status: "doing", done: false });
  });

  it("filters and sorts", async () => {
    const project = await team.tasks.createProject(maria, "Garden");
    const make = (title: string, more: object) => team.tasks.create(maria, { title: `zz ${title}`, ...more });
    await make("late", { dueOn: "2026-12-01", priority: 1 });
    await make("soon", { dueOn: "2026-12-12", priority: 3, projectId: project.id });
    await make("later", { dueOn: "2027-02-01", assigneeId: james.user.id });
    await make("done late", { dueOn: "2026-12-01", status: "done" });
    await make("whenever", { status: "doing" });
    const find = async (query: object) => (await team.tasks.list(maria, { q: "zz", today: "2026-12-10", ...query })).map((t) => t.title.slice(3));
    expect(await find({ sort: "title" })).toEqual(["late", "later", "soon", "whenever"]);
    expect(await find({ sort: "due", finished: true })).toEqual(["late", "soon", "later", "whenever", "done late"]);
    expect(await find({ due: "late", finished: true })).toEqual(["late"]);
    expect(await find({ due: "week", sort: "due" })).toEqual(["late", "soon"]);
    expect(await find({ due: "none" })).toEqual(["whenever"]);
    const due = async (s: typeof maria, today: string) => (await team.tasks.dueFor(s, today)).filter((t) => t.title.startsWith("zz ")).map((t) => t.title.slice(3));
    // Nobody's, so they're for Maria, who made them. The one given to James is his.
    expect(await due(maria, "2026-12-12")).toEqual(["late", "soon"]);
    expect(await due(maria, "2026-12-11")).toEqual(["late"]);
    expect(await due(james, "2027-01-31")).toEqual([]);
    expect(await due(james, "2027-02-01")).toEqual(["later"]);
    expect(await find({ status: "done" })).toEqual(["done late"]);
    expect(await find({ priority: 1 })).toEqual(["soon", "late"]);
    expect(await find({ projectId: project.id })).toEqual(["soon"]);
    expect(await find({ projectId: "none", assignee: "none", sort: "title" })).toEqual(["late", "whenever"]);
  });

  it("saves views for the workspace", async () => {
    const v = await team.tasks.saveView(maria, { name: "My board", config: { layout: "board", assignee: "me", sort: "due", group: "project" } });
    expect(await team.tasks.views(lena)).toMatchObject([{ name: "My board", config: { layout: "board", assignee: "me", group: "project" } }]);
    expect(await team.tasks.views(other)).toEqual([]);
    expect((await team.tasks.saveView(james, { id: v.id, config: { layout: "list" } })).name).toBe("My board");
    await expect(team.tasks.saveView(other, { id: v.id, config: {} })).rejects.toMatchObject({ code: "not_found" });
    await expect(team.tasks.saveView(lena, { name: "x", config: {} })).rejects.toThrow(AccessDenied);
    await expect(team.tasks.removeView(james, v.id)).rejects.toThrow(AccessDenied);
    await team.tasks.removeView(maria, v.id);
    expect(await team.tasks.views(maria)).toEqual([]);
  });
});
