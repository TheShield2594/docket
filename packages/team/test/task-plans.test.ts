import { AccessDenied } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;
const missing = { code: "not_found" };
const hours = (n: number) => new Date(Date.now() + n * 3_600_000);
/** A day far enough ahead that nothing about it has gone by. */
const day = hours(24 * 30).toISOString().slice(0, 10);
const at = (time: string, plus = 0) => new Date(Date.parse(`${day}T${time}:00Z`) + plus);

describe.skipIf(!h)("reminders, sections, labels and focus", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const told = async (s: typeof maria) => (await team.inbox.list(s)).filter((n) => n.type === "taskdue").map((n) => n.about.title);

  it("reminds whoever has the task, once, at the chosen time", async () => {
    const t = await team.tasks.create(maria, { title: "Call the bank", assigneeId: james.user.id, dueOn: day, dueTime: "15:00", tz: "UTC", reminders: [0, 60] });
    expect(await team.tasks.remindDue(at("13:59"))).toBe(0);
    expect(await team.tasks.remindDue(at("14:00"))).toBe(1);
    expect(await team.tasks.remindDue(at("14:00", 1000))).toBe(0);
    expect(await told(james)).toEqual(["Call the bank"]);
    expect([await told(maria), await told(lena)]).toEqual([[], []]);
    // It's Lena's by the time it's due.
    await team.tasks.update(maria, t.id, { assigneeId: lena.user.id });
    const both = await Promise.all([team.tasks.remindDue(at("15:00")), team.tasks.remindDue(at("15:00"))]);
    expect(both[0]! + both[1]!).toBe(1);
    expect(await told(lena)).toEqual(["Call the bank"]);
  });

  it("moves reminders with the due date, and drops them when it's finished", async () => {
    const t = await team.tasks.create(maria, { title: "Move me", dueOn: day, dueTime: "10:00", tz: "Europe/Amsterdam", reminders: [30] });
    const when = async () => (await team.tasks.get(maria, t.id)).reminders.map((r) => [r.remindAt?.toISOString() ?? null, !!r.givenAt]);
    const first = (await when())[0]![0];
    await team.tasks.update(maria, t.id, { dueTime: "11:00", tz: "Europe/Amsterdam" });
    expect(Date.parse((await when())[0]![0] as string) - Date.parse(first as string)).toBe(3_600_000);
    // Someone elsewhere changing something else doesn't move it.
    await team.tasks.update(james, t.id, { dueOn: day, dueTime: "11:00", priority: 2, tz: "Asia/Tokyo" });
    expect((await team.tasks.get(maria, t.id)).task.dueTz).toBe("Europe/Amsterdam");
    await team.tasks.update(maria, t.id, { status: "done" });
    expect(await when()).toEqual([[null, false]]);
    await team.tasks.update(maria, t.id, { status: "todo", dueOn: "2020-01-01" });
    // Its time has long gone: nobody is told years late.
    expect((await when())[0]![1]).toBe(true);
    await team.tasks.update(maria, t.id, { dueOn: "" });
    expect((await team.tasks.get(maria, t.id)).task).toMatchObject({ dueOn: null, dueTime: null });
    expect(await when()).toEqual([[null, false]]);
    await expect(team.tasks.update(maria, t.id, { dueTime: "10:00" })).rejects.toThrow("day");
    await expect(team.tasks.create(maria, { title: "x", dueOn: day, dueTime: "25:00" })).rejects.toThrow("time");
  });

  it("puts a reminder off for one person only", async () => {
    const t = await team.tasks.create(maria, { title: "Put me off", assigneeId: james.user.id, dueOn: day, dueTime: "08:00", tz: "UTC", reminders: [0] });
    await team.tasks.remindDue(at("08:00"));
    expect(await told(james)).toContain("Put me off");
    await team.tasks.remindLater(james, t.id, at("09:00"));
    expect(await told(james)).not.toContain("Put me off");
    expect((await team.tasks.get(james, t.id)).later).toEqual(at("09:00"));
    expect((await team.tasks.get(maria, t.id)).later).toBeNull();
    await team.tasks.remindDue(at("09:00"));
    expect(await told(james)).toContain("Put me off");
    expect(await told(maria)).toEqual([]);
    expect((await team.tasks.get(james, t.id)).later).toBeNull();
    await expect(team.tasks.remindLater(james, t.id, hours(-1))).rejects.toMatchObject({ code: "invalid" });
    await expect(team.tasks.remindLater(other, t.id, hours(1))).rejects.toMatchObject(missing);
    await expect(team.tasks.addReminder(lena, t.id, 10)).rejects.toThrow(AccessDenied);
    await expect(team.tasks.addReminder(other, t.id, 10)).rejects.toMatchObject(missing);
    await expect(team.tasks.addReminder(maria, t.id, 1.5)).rejects.toMatchObject({ code: "invalid" });
  });

  it("passes reminders, labels and its place on to the next occurrence", async () => {
    const p = await team.tasks.createProject(maria, "Weekly");
    const section = await team.tasks.addSection(maria, p.id, "Admin");
    const t = await team.tasks.create(maria, { title: "Timesheets", sectionId: section.id, dueOn: day, dueTime: "16:00", tz: "UTC", repeatRule: "weekly", reminders: [10] });
    expect(t.projectId).toBe(p.id);
    await team.tasks.addLabel(maria, t.id, "Money");
    await team.tasks.update(maria, t.id, { status: "done" }, { today: day });
    const next = (await team.tasks.list(maria, { projectId: p.id }))[0]!;
    expect(next).toMatchObject({ dueTime: "16:00", dueTz: "UTC", sectionId: section.id, position: t.position });
    expect(next.labels.map((l) => l.name)).toEqual(["Money"]);
    expect((await team.tasks.get(maria, next.id)).reminders.map((r) => r.remindAt)).toEqual([new Date(at("15:50").getTime() + 7 * 86_400_000)]);
  });

  it("keeps the order people make, in sections too, and the usual one by default", async () => {
    const p = await team.tasks.createProject(maria, "Move house");
    const [a, b, c] = [await team.tasks.create(maria, { title: "a", projectId: p.id }), await team.tasks.create(maria, { title: "b", projectId: p.id }), await team.tasks.create(maria, { title: "c", projectId: p.id, priority: 3 })];
    const titles = async (sort?: "manual") => (await team.tasks.list(maria, { projectId: p.id, sort })).map((t) => t.title).join("");
    expect([await titles(), await titles("manual")]).toEqual(["cab", "abc"]);
    await team.tasks.place(james, c.id, a.id);
    await team.tasks.place(maria, a.id, null);
    expect([await titles(), await titles("manual")]).toEqual(["cab", "cba"]);

    const [pack, clean] = [await team.tasks.addSection(maria, p.id, "Pack"), await team.tasks.addSection(maria, p.id, "Clean")];
    await team.tasks.place(maria, b.id, null, { sectionId: pack.id });
    expect((await team.tasks.get(maria, b.id)).task).toMatchObject({ sectionId: pack.id, sectionName: "Pack", projectId: p.id });
    await team.tasks.moveSection(maria, clean.id, -1);
    expect((await team.tasks.sections(maria, p.id)).map((x) => x.name)).toEqual(["Clean", "Pack"]);
    // In another project, its section is left behind.
    const q = await team.tasks.createProject(maria, "Elsewhere");
    await team.tasks.update(maria, b.id, { projectId: q.id, sectionId: pack.id });
    expect((await team.tasks.get(maria, b.id)).task).toMatchObject({ sectionId: null, projectId: q.id });
    await team.tasks.update(maria, b.id, { sectionId: clean.id });
    await team.tasks.removeSection(maria, clean.id);
    expect((await team.tasks.get(maria, b.id)).task).toMatchObject({ sectionId: null, projectId: p.id });
    await expect(team.tasks.place(lena, a.id, null)).rejects.toThrow(AccessDenied);
    await expect(team.tasks.place(other, a.id, null)).rejects.toMatchObject(missing);
    await expect(team.tasks.addSection(other, p.id, "x")).rejects.toMatchObject({ code: "invalid" });
    await expect(team.tasks.update(other, a.id, { sectionId: pack.id })).rejects.toMatchObject(missing);
  });

  it("filters by label, in a saved view too", async () => {
    const [x, y] = [await team.tasks.create(maria, { title: "Paint" }), await team.tasks.create(maria, { title: "Plaster" })];
    const l = await team.tasks.addLabel(maria, x.id, "  On   site ");
    expect((await team.tasks.addLabel(james, y.id, "ON SITE")).id).toBe(l.id);
    await team.tasks.takeLabel(james, y.id, l.id);
    const view = await team.tasks.saveView(maria, { name: "On site", config: { label: l.id } });
    const opened = (await team.tasks.views(lena)).find((v) => v.id === view.id)!;
    expect((await team.tasks.list(lena, opened.config)).map((t) => [t.title, t.labels.map((z) => z.name)])).toEqual([["Paint", ["On site"]]]);
    expect((await team.tasks.labels(lena)).find((z) => z.id === l.id)).toEqual({ id: l.id, name: "On site", open: 1 });
    expect(await team.tasks.labels(other)).toEqual([]);
    await expect(team.tasks.removeLabel(james, l.id)).rejects.toThrow(AccessDenied);
    await expect(team.tasks.removeLabel(other, l.id)).rejects.toMatchObject(missing);
    await team.tasks.removeLabel(maria, l.id);
    expect(await team.tasks.list(lena, opened.config)).toEqual([]);
  });

  it("records focus on the task, for whoever did it, one at a time", async () => {
    const [x, y] = [await team.tasks.create(maria, { title: "Write" }), await team.tasks.create(maria, { title: "Read" })];
    const f = await team.tasks.startFocus(lena, x.id, 25);
    await h.pool.query("update team_task_focus set started_at = now() - interval '10 minutes' where id = $1", [f.id]);
    expect((await team.tasks.focusing(lena))?.title).toBe("Write");
    await Promise.all([team.tasks.startFocus(lena, y.id, 25), team.tasks.startFocus(lena, y.id, 25)]);
    const { focus } = await team.tasks.get(lena, x.id);
    expect(focus.map((z) => [z.taskId, z.minutes, Math.round((z.endedAt!.getTime() - z.startedAt.getTime()) / 60_000)])).toEqual([[x.id, 25, 10]]);
    expect((await team.tasks.get(maria, x.id)).focus).toEqual([]);
    await team.tasks.stopFocus(lena);
    // A few seconds aren't worth keeping.
    expect((await team.tasks.get(lena, y.id)).focus).toEqual([]);
    expect(await team.tasks.focusing(lena)).toBeNull();
    await expect(team.tasks.startFocus(other, x.id, 25)).rejects.toMatchObject(missing);
    await expect(team.tasks.startFocus(lena, x.id, 0)).rejects.toMatchObject({ code: "invalid" });
  });

  it("keeps a time on the clock it's shown on, whoever changes it", async () => {
    const t = await team.tasks.create(maria, { title: "Zoned", dueOn: day, dueTime: "10:00", tz: "UTC", reminders: [0] });
    await team.tasks.update(james, t.id, { dueTime: "11:00", tz: "Asia/Tokyo" });
    const { task, reminders } = await team.tasks.get(maria, t.id);
    expect(task).toMatchObject({ dueTime: "11:00", dueTz: "UTC" });
    expect(reminders[0]!.remindAt).toEqual(at("11:00"));
  });

  it("gives a task from before zones were kept that of who needs one, reminders too", async () => {
    const make = async () => {
      const t = await team.tasks.create(maria, { title: "Old", dueOn: day, tz: "UTC" });
      await h.pool.query("update team_tasks set due_tz = null where id = $1", [t.id]);
      return t.id;
    };
    const when = async (id: string) => (await team.tasks.get(maria, id)).reminders.map((r) => r.remindAt);
    const a = await make();
    await team.tasks.addReminder(maria, a, 0, "Asia/Tokyo");
    expect(await when(a)).toEqual([at("00:00")]);
    const b = await make();
    await team.tasks.addReminder(maria, b, 0);
    expect(await when(b)).toEqual([at("09:00")]);
    await team.tasks.update(maria, b, { priority: 2, tz: "Asia/Tokyo" });
    expect(await when(b)).toEqual([at("00:00")]);
  });

  it("moves a task and changes what it's under together, or neither", async () => {
    const [x, y] = [await team.tasks.create(maria, { title: "x" }), await team.tasks.create(maria, { title: "y" })];
    const now = async (id: string) => (await team.tasks.get(maria, id)).task;
    const was = await now(y.id);
    await expect(team.tasks.place(maria, y.id, x.id, { sectionId: "sec_none" })).rejects.toThrow();
    expect(await now(y.id)).toMatchObject({ position: was.position, sectionId: null });
    await team.tasks.place(maria, y.id, x.id, { status: "doing" });
    expect((await now(y.id)).position).toBeLessThan((await now(x.id)).position);
    expect((await now(y.id)).status).toBe("doing");
    // Someone who left can still have it while it's moved.
    await h.pool.query("update team_tasks set assignee_id = 'usr_left' where id = $1", [y.id]);
    await team.tasks.place(maria, y.id, null, { assigneeId: "usr_left" });
    expect((await now(y.id)).position).toBeGreaterThan((await now(x.id)).position);
  });

  it("ends only the session it's asked to", async () => {
    const t = await team.tasks.create(maria, { title: "Two pages" });
    const a = await team.tasks.startFocus(maria, t.id, 25);
    const b = await team.tasks.startFocus(maria, t.id, 25);
    await team.tasks.stopFocus(maria, a.id);
    expect((await team.tasks.focusing(maria))?.focus.id).toBe(b.id);
    await team.tasks.stopFocus(maria, b.id);
    expect(await team.tasks.focusing(maria)).toBeNull();
  });
});
