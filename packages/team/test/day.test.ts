import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isEvening, isLate, leftOver, meantFor, movesBlock, nextFree, nextUp, placed, planFor, readKey, stepped, untilText, type Planned } from "../src/day";
import { dayOf, fromLocal } from "../src/time";
import { setup, type Setup } from "./helpers";

const at = (s: string) => new Date(s);
const p = (id: string, on: string, position = 0, more: Partial<Planned & { done: boolean }> = {}) => ({ kind: "task" as const, id, on, position, evening: false, done: false, ...more });

describe("a day's plan", () => {
  it("has a day's own things in the order chosen, with the evening's apart", () => {
    const plan = planFor([p("b", "2026-03-10", 2), p("a", "2026-03-10", 1), p("c", "2026-03-10", 0, { evening: true }), p("d", "2026-03-11")], "2026-03-10");
    expect(plan.day.map((x) => x.id)).toEqual(["a", "b"]);
    expect(plan.evening.map((x) => x.id)).toEqual(["c"]);
  });

  it("offers what wasn't finished on any earlier day, but not events or what's done", () => {
    const all = [p("today", "2026-03-10"), p("late", "2026-03-09", 1), p("older", "2026-03-02", 5), p("done", "2026-03-09", 0, { done: true }), p("tomorrow", "2026-03-11"), { ...p("met", "2026-03-09"), kind: "event" as const }, p("evening", "2026-03-09", 0, { evening: true })];
    expect(leftOver(all, "2026-03-10").map((x) => x.id)).toEqual(["older", "late", "evening"]);
  });

  it("turns over at midnight on the person's own clock, clock changes included", () => {
    const plan = [p("a", "2026-03-28")];
    const left = (now: string, tz: string) => leftOver(plan, dayOf(at(now), tz)).length;
    expect([left("2026-03-28T23:59:00Z", "Europe/London"), left("2026-03-29T00:00:00Z", "Europe/London")]).toEqual([0, 1]);
    // The same moment is still the 28th in New York, and was the 29th hours ago in Auckland.
    expect(left("2026-03-29T00:00:00Z", "America/New_York")).toBe(0);
    expect(left("2026-03-28T11:00:00Z", "Pacific/Auckland")).toBe(1);
    // The clocks go forward in the night that ends the 28th, and back in the one that ends 24 October.
    expect([left("2026-03-29T03:59:00Z", "America/New_York"), left("2026-03-29T04:00:00Z", "America/New_York")]).toEqual([0, 1]);
    expect([dayOf(at("2026-10-25T23:59:00Z"), "Europe/London"), dayOf(at("2026-10-24T23:00:00Z"), "Europe/London")]).toEqual(["2026-10-25", "2026-10-25"]);
    expect(leftOver([p("n", "2026-12-31")], dayOf(at("2027-01-01T00:30:00Z"), "UTC"))).toHaveLength(1);
  });

  it("puts something before another, at the end, or in the other part of the day", () => {
    const order = { day: ["a", "b", "c"], evening: ["d"] };
    expect(placed(order, "c", { evening: false, before: "a" })).toEqual({ day: ["c", "a", "b"], evening: ["d"] });
    expect(placed(order, "a", { evening: false })).toEqual({ day: ["b", "c", "a"], evening: ["d"] });
    expect(placed(order, "a", { evening: true, before: "d" })).toEqual({ day: ["b", "c"], evening: ["a", "d"] });
    expect(placed(order, "d", { evening: false, before: "gone" })).toEqual({ day: ["a", "b", "c", "d"], evening: [] });
    expect(placed(order, "a", { evening: false, before: "a" })).toEqual(order);
    expect(order).toEqual({ day: ["a", "b", "c"], evening: ["d"] });
  });

  it("moves something a place at a time, through to the evening and back", () => {
    const order = { day: ["a", "b"], evening: ["c"] };
    expect(stepped(order, "a", 1)).toEqual({ day: ["b", "a"], evening: ["c"] });
    expect(stepped(order, "b", -1)).toEqual({ day: ["b", "a"], evening: ["c"] });
    expect(stepped(order, "b", 1)).toEqual({ day: ["a"], evening: ["b", "c"] });
    expect(stepped(order, "c", -1)).toEqual({ day: ["a", "b", "c"], evening: [] });
    expect([stepped(order, "a", -1), stepped(order, "c", 1), stepped(order, "z", 1)]).toEqual([order, order, order]);
  });

  it("knows the evening by the clock where the person is", () => {
    expect(isEvening(at("2026-07-01T16:00:00Z"), "Europe/London")).toBe(true);
    expect(isEvening(at("2026-01-01T16:59:00Z"), "Europe/London")).toBe(false);
    expect(isEvening(at("2026-01-01T17:00:00Z"), "America/New_York")).toBe(false);
    expect([isLate(at("2026-01-01T15:59:00Z"), "UTC"), isLate(at("2026-01-01T16:00:00Z"), "UTC")]).toEqual([false, true]);
  });

  it("plans what's captured for today unless it's due later", () => {
    expect([meantFor(undefined, "2026-03-10"), meantFor("2026-03-09", "2026-03-10"), meantFor("2026-03-10", "2026-03-10"), meantFor("2026-03-11", "2026-03-10")]).toEqual(["2026-03-10", "2026-03-10", "2026-03-10", null]);
  });

  it("moves today's time for a task, and leaves an earlier day's as it was", () => {
    const now = at("2026-03-10T15:00:00Z");
    const midnight = fromLocal("2026-03-10T00:00", "UTC");
    expect(movesBlock({ endsAt: at("2026-03-10T10:00:00Z") }, now, midnight)).toBe(true);
    expect(movesBlock({ endsAt: at("2026-03-12T10:00:00Z") }, now, midnight)).toBe(true);
    expect(movesBlock({ endsAt: at("2026-03-09T10:00:00Z") }, now, midnight)).toBe(false);
  });

  it("says what's on or next", () => {
    const e = (id: string, from: string, to: string, allDay = false) => ({ id, startsAt: at(`2026-03-10T${from}:00Z`), endsAt: at(`2026-03-10T${to}:00Z`), allDay });
    const list = [e("day", "00:00", "23:00", true), e("a", "09:00", "10:00"), e("b", "11:00", "12:00")];
    const next = (now: string) => {
      const n = nextUp(list, at(`2026-03-10T${now}:00Z`));
      return n && [n.event.id, n.minutes];
    };
    expect([next("08:15"), next("09:30"), next("10:00"), next("12:00")]).toEqual([["a", 45], ["a", -30], ["b", 60], null]);
    // Unless the next is about to start.
    list.push(e("c", "11:55", "12:30"));
    expect([next("11:30"), next("11:45")]).toEqual([["b", -30], ["c", 10]]);
    expect([untilText(-5), untilText(20), untilText(60), untilText(135)]).toEqual(["now", "in 20 min", "in 1 h", "in 2 h 15 min"]);
  });

  it("finds the next free hour that ends by midnight", () => {
    const b = (from: string, to: string) => ({ startsAt: at(`2026-03-10T${from}:00Z`), endsAt: at(`2026-03-10T${to}:00Z`) });
    const free = (now: string, busy: ReturnType<typeof b>[]) => nextFree(busy, at(`2026-03-10T${now}:00Z`), at("2026-03-11T00:00:00Z"))?.startsAt.toISOString().slice(11, 16) ?? null;
    expect([free("09:05", []), free("09:00", [b("10:00", "11:00")]), free("09:05", [b("10:00", "11:00"), b("08:00", "09:30")]), free("09:00", [b("09:00", "12:00"), b("09:30", "10:00")]), free("23:00", []), free("23:01", [])]).toEqual(["09:15", "09:00", "11:00", "12:00", "23:00", null]);
  });

  it("reads only keys it knows", () => {
    expect([readKey("task:tsk_1"), readKey("event:a:b"), readKey("note:1"), readKey("task:"), readKey("")]).toEqual([{ kind: "task", id: "tsk_1" }, { kind: "event", id: "a:b" }, null, null, null]);
  });
});

const h = await setup();
describe.skipIf(!h)("planning a day", () => {
  const { team, maria, james, lena, other } = (h ?? {}) as Setup;
  afterAll(() => h?.drop());
  const day = "2026-03-10";
  let a = "", b = "", c = "";
  beforeAll(async () => {
    [a, b, c] = (await Promise.all(["Alpha", "Bravo", "Charlie"].map((title) => team.tasks.create(maria, { title, dueOn: "2026-04-01" })))).map((t) => t.id) as [string, string, string];
  });
  const task = (id: string) => ({ kind: "task" as const, id });
  const titles = async (on = day, s = maria) => {
    const v = await team.day.get(s, on);
    return { day: v.day.map((x) => x.about.title), evening: v.evening.map((x) => x.about.title), left: v.left.map((x) => x.about.title) };
  };

  it("plans and orders without touching due dates, for one person", async () => {
    await team.day.plan(maria, [task(a), task(b), task(c)], day);
    await team.day.arrange(maria, day, { day: [`task:${b}`, `task:${a}`, "task:nothing"], evening: [`task:${c}`] });
    expect(await titles()).toEqual({ day: ["Bravo", "Alpha"], evening: ["Charlie"], left: [] });
    expect((await team.tasks.get(maria, a)).task.dueOn).toBe("2026-04-01");
    expect(await titles(day, james)).toEqual({ day: [], evening: [], left: [] });
  });

  it("shows today's plan however much was finished before", async () => {
    await h!.pool.query("insert into team_tasks (id, workspace_id, number, title, status, created_by, finished_at) select 'tsk_old' || n, $1, 100000 + n, 'Old', 'done', $2, now() from generate_series(1, 1100) n", [maria.workspaceId, maria.user.id]);
    await h!.pool.query("insert into team_day_plans (workspace_id, user_id, kind, entity_id, planned_on, planned_order) select $1, $2, 'task', 'tsk_old' || n, '2026-03-09', n from generate_series(1, 1100) n", [maria.workspaceId, maria.user.id]);
    expect(await titles()).toEqual({ day: ["Bravo", "Alpha"], evening: ["Charlie"], left: [] });
    expect(await team.tasks.some(maria, Array.from({ length: 600 }, (_, i) => `tsk_old${i + 1}`))).toHaveLength(600);
    await h!.pool.query("delete from team_day_plans where entity_id like 'tsk_old%'");
    await h!.pool.query("delete from team_tasks where id like 'tsk_old%'");
  });

  it("offers what's unfinished the next day, and moves it once", async () => {
    await team.tasks.update(maria, b, { status: "done" });
    expect(await titles("2026-03-11")).toEqual({ day: [], evening: [], left: ["Alpha", "Charlie"] });
    await team.day.plan(maria, [task(a)], "2026-03-11");
    expect(await titles("2026-03-11")).toEqual({ day: ["Alpha"], evening: [], left: ["Charlie"] });
    expect(await titles()).toEqual({ day: ["Bravo"], evening: ["Charlie"], left: [] });
    await team.day.unplan(maria, [task(c)]);
    expect((await titles("2026-03-11")).left).toEqual([]);
  });

  it("keeps private time for a task, and moves it instead of adding another", async () => {
    const now = at("2026-03-11T08:00:00Z");
    const times = (from: string, to: string) => ({ startsAt: at(from), endsAt: at(to) });
    const first = await team.day.block(maria, a, times("2026-03-11T09:00:00Z", "2026-03-11T10:00:00Z"), "Europe/London", now);
    const second = await team.day.block(maria, a, times("2026-03-11T18:00:00Z", "2026-03-11T19:00:00Z"), "Europe/London", now);
    expect(second).toEqual({ eventId: first.eventId, moved: true });
    const mine = (await team.events.between(maria, at("2026-03-11T00:00:00Z"), at("2026-03-12T00:00:00Z"))).filter((e) => e.title === "Alpha");
    expect(mine.map((e) => [e.startsAt, e.ownerId])).toEqual([[at("2026-03-11T18:00:00Z"), maria.user.id]]);
    expect(await team.events.between(james, at("2026-03-11T00:00:00Z"), at("2026-03-12T00:00:00Z"))).toEqual([]);
    expect((await team.day.get(maria, "2026-03-11")).day[0]!.block!.startsAt).toEqual(at("2026-03-11T18:00:00Z"));

    // Taken off and put back, the time still counts for it. Someone else's event never does.
    await team.day.unplan(maria, [task(a)]);
    const theirs = await team.events.create(james, { title: "James's", isPrivate: true, ...times("2026-03-11T10:00:00Z", "2026-03-11T11:00:00Z") });
    await team.day.plan(maria, [{ ...task(a), blockId: theirs.id }], "2026-03-11");
    expect((await team.day.get(maria, "2026-03-11")).day[0]!.block ?? null).toBeNull();
    await team.day.plan(maria, [{ ...task(a), blockId: first.eventId }], "2026-03-11");
    expect((await team.day.get(maria, "2026-03-11")).day[0]!.block!.id).toBe(first.eventId);

    // The day after, what was kept yesterday stays as it was, and the task is planned for the new day.
    const next = await team.day.block(maria, a, times("2026-03-12T18:00:00Z", "2026-03-12T19:00:00Z"), "Europe/London", at("2026-03-12T08:00:00Z"));
    expect(next.moved).toBe(false);
    expect(await titles("2026-03-12")).toEqual({ day: [], evening: ["Alpha"], left: [] });

    await team.events.remove(maria, next.eventId);
    expect((await team.day.get(maria, "2026-03-12")).evening[0]!.block).toBeNull();
    await expect(team.day.block(lena, a, times("2026-03-12T18:00:00Z", "2026-03-12T19:00:00Z"), "UTC")).rejects.toThrow();
  });

  it("only plans what someone can see, and forgets what's deleted", async () => {
    await expect(team.day.plan(other, [task(a)], day)).rejects.toThrow("can't see it");
    const secret = await team.events.create(james, { title: "Dentist", startsAt: at("2026-03-10T09:00:00Z"), endsAt: at("2026-03-10T10:00:00Z"), isPrivate: true });
    await expect(team.day.plan(maria, [{ kind: "event", id: secret.id }], day)).rejects.toThrow("can't see it");
    await expect(team.day.plan(maria, [task(a)], "2026-02-30")).rejects.toThrow("real day");
    await expect(team.day.plan(maria, [{ kind: "note" as never, id: "x" }], day)).rejects.toThrow("Only tasks and events");
    await team.tasks.remove(maria, a);
    expect((await titles("2026-03-12")).evening).toEqual([]);
  });

  it("keeps a note of the day, shown to its writer the next", async () => {
    await team.day.planned(maria, day);
    await team.day.review(maria, day, "Finished the letters.");
    expect(await team.day.get(maria, day)).toMatchObject({ note: "Finished the letters.", planned: true, reviewed: true, before: null });
    expect(await team.day.get(maria, "2026-03-11")).toMatchObject({ note: "", planned: false, before: { day, note: "Finished the letters." } });
    expect((await team.day.get(james, "2026-03-11")).before).toBeNull();
  });
});
