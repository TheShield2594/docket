import { describe, expect, it } from "vitest";
import { isMyDue, isMyEvent, isOver, stillWaiting } from "../lib/today";

const event = (o: Partial<Parameters<typeof isMyEvent>[0]> = {}) => ({ startsAt: new Date("2026-12-25T10:30:00Z"), endsAt: new Date("2026-12-25T11:00:00Z"), allDay: false, attendees: [], ownerId: null, answer: null, ...o });

describe("events on Today", () => {
  it("has the ones somebody is asked to, their own, and ones for nobody in particular", () => {
    expect(isMyEvent(event({ attendees: ["me", "ann"] }), "me", "2026-12-25")).toBe(true);
    expect(isMyEvent(event(), "me", "2026-12-25")).toBe(true);
    expect(isMyEvent(event({ attendees: ["ann"], ownerId: "me" }), "me", "2026-12-25")).toBe(true);
    expect(isMyEvent(event({ attendees: ["ann"] }), "me", "2026-12-25")).toBe(false);
    expect(isMyEvent(event({ attendees: ["me"], answer: "declined" }), "me", "2026-12-25")).toBe(false);
  });

  it("keeps all-day events to their own days, whatever the zone", () => {
    const e = event({ allDay: true, startsAt: new Date("2026-12-25T00:00:00Z"), endsAt: new Date("2026-12-26T00:00:00Z") });
    expect(["2026-12-24", "2026-12-25", "2026-12-26"].map((d) => isMyEvent(e, "me", d))).toEqual([false, true, false]);
  });

  it("knows when one is over", () => {
    expect(isOver(event(), new Date("2026-12-25T10:59:00Z"))).toBe(false);
    expect(isOver(event(), new Date("2026-12-25T11:00:00Z"))).toBe(true);
    expect(isOver(event({ allDay: true }), new Date("2026-12-25T23:00:00Z"))).toBe(false);
  });
});

describe("tasks on Today", () => {
  const task = (dueOn: string | null, assigneeId: string | null, createdBy = "ann") => ({ dueOn, assigneeId, createdBy });
  it("has a person's own up to today, and nobody's if they made it", () => {
    const due = (t: ReturnType<typeof task>) => isMyDue(t, "me", "2026-12-25");
    expect(due(task("2026-12-25", "me"))).toBe(true);
    expect(due(task("2026-12-01", "me"))).toBe(true);
    expect(due(task("2026-12-26", "me"))).toBe(false);
    expect(due(task(null, "me"))).toBe(false);
    expect(due(task("2026-12-25", null, "me"))).toBe(true);
    expect(due(task("2026-12-25", null))).toBe(false);
    expect(due(task("2026-12-25", "ann", "me"))).toBe(false);
  });
});

it("doesn't list a task or event twice", () => {
  const items = [{ kind: "task", entityId: "1" }, { kind: "event", entityId: "2" }, { kind: "thread", entityId: "1" }, { kind: "task", entityId: "3" }];
  expect(stillWaiting(items, [{ id: "1" }], [{ id: "2" }])).toEqual([{ kind: "thread", entityId: "1" }, { kind: "task", entityId: "3" }]);
});
