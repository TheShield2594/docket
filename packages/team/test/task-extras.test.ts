import { describe, expect, it } from "vitest";
import { focusEnd, focusLeft, focusSpent } from "../src/focus";
import { ORDER_STEP, placeBefore, type Placed } from "../src/order";
import { cleanTaskView, groupTasks, isTime, reminderAt, remindLabel, taskHref, taskViewFrom } from "../src/tasks";

describe("reminder times", () => {
  const due = (dueOn: string | null, dueTime: string | null, dueTz: string | null) => ({ dueOn, dueTime, dueTz });
  const iso = (d: Date | null) => d?.toISOString() ?? null;

  it("counts back from the time on the clock where it was set", () => {
    expect(iso(reminderAt(due("2027-01-15", "15:00", "Europe/Amsterdam"), 0))).toBe("2027-01-15T14:00:00.000Z");
    expect(iso(reminderAt(due("2027-07-15", "15:00", "Europe/Amsterdam"), 30))).toBe("2027-07-15T12:30:00.000Z");
    expect(iso(reminderAt(due("2027-01-15", "00:10", "UTC"), 1440))).toBe("2027-01-14T00:10:00.000Z");
  });
  it("copes with clocks changing, no time, no date and nonsense", () => {
    // 02:30 is skipped that night in Amsterdam.
    expect(iso(reminderAt(due("2027-03-28", "02:30", "Europe/Amsterdam"), 0))).toBe("2027-03-28T01:30:00.000Z");
    expect(iso(reminderAt(due("2027-01-15", null, "UTC"), 60))).toBe("2027-01-15T08:00:00.000Z");
    expect(iso(reminderAt(due("2027-01-15", "10:00", "Not/AZone"), 0))).toBe("2027-01-15T10:00:00.000Z");
    expect(reminderAt(due(null, "10:00", "UTC"), 0)).toBeNull();
    expect(["00:00", "23:59", "24:00", "9:00", "12:60", 5].map(isTime)).toEqual([true, true, false, false, false, false]);
  });
  it("says when in words", () => {
    expect([0, 10, 60, 90, 180, 1440, 2880, 10_080].map(remindLabel)).toEqual(["When it's due", "10 minutes before", "1 hour before", "90 minutes before", "3 hours before", "1 day before", "2 days before", "1 week before"]);
  });
});

describe("an order people choose", () => {
  const items = (...positions: number[]): Placed[] => positions.map((position, i) => ({ id: "abcdefgh"[i]!, position }));
  const after = (all: Placed[], changes: Placed[]) => {
    const now = new Map(changes.map((c) => [c.id, c.position]));
    return all.map((x) => ({ ...x, position: now.get(x.id) ?? x.position })).sort((x, y) => x.position - y.position).map((x) => x.id).join("");
  };
  it("changes one thing when there's room", () => {
    const all = items(1024, 2048, 3072);
    expect(placeBefore(all, "c", "a")).toHaveLength(1);
    expect(after(all, placeBefore(all, "c", "a"))).toBe("cab");
    expect(after(all, placeBefore(all, "c", "b"))).toBe("acb");
    expect(after(all, placeBefore(all, "a", null))).toBe("bca");
    expect(after(all, placeBefore(all, "b", "b"))).toBe("acb");
    expect(placeBefore([], "a", null)).toEqual([{ id: "a", position: ORDER_STEP }]);
  });
  it("makes room when there's none", () => {
    const all = items(5, 5, 5, 5, 9000);
    const changes = placeBefore(all, "d", "b");
    expect(after(all, changes)).toBe("adbce");
    expect(changes.some((c) => c.id === "e")).toBe(false);
  });
  it("still holds after many moves into the same gap", () => {
    let all = items(1024, 2048, 3072);
    for (let i = 0; i < 200; i++) {
      const [first, second, third] = all;
      const now = new Map(placeBefore(all, third!.id, second!.id).map((c) => [c.id, c.position]));
      all = all.map((x) => ({ ...x, position: now.get(x.id) ?? x.position })).sort((x, y) => x.position - y.position);
      expect(all.map((x) => x.id)).toEqual([first!.id, third!.id, second!.id]);
      expect(new Set(all.map((x) => x.position)).size).toBe(3);
    }
  });
});

describe("focus sessions", () => {
  const at = (minutes: number, seconds = 0) => new Date(Date.UTC(2027, 0, 1, 10, minutes, seconds));
  it("end when stopped, or when their time is up", () => {
    const f = { startedAt: at(0), minutes: 25, endedAt: null };
    expect([focusEnd(f, at(10)), focusLeft(f, at(10)), focusSpent(f, at(10, 30))]).toEqual([null, 900, 10]);
    expect([focusEnd(f, at(59)), focusLeft(f, at(59)), focusSpent(f, at(59))]).toEqual([at(25), 0, 25]);
    const stopped = { ...f, endedAt: at(7) };
    expect([focusEnd(stopped, at(8)), focusSpent(stopped, at(59))]).toEqual([at(7), 7]);
    expect(focusSpent({ ...f, endedAt: at(50) }, at(59))).toBe(25);
  });
});

describe("views with labels and own order", () => {
  it("leaves views saved before as they were", () => {
    expect(cleanTaskView({ layout: "list" })).toEqual({ layout: "list", sort: "priority", group: "none" });
    expect(taskHref(cleanTaskView({ layout: "list", assignee: "me" }))).toBe("/tasks?view=list&assignee=me");
  });
  it("keeps a label and own order in the address", () => {
    const view = cleanTaskView({ label: "lbl_1", sort: "manual", group: "section" });
    expect(taskViewFrom(Object.fromEntries(new URL(taskHref(view), "http://x").searchParams))).toEqual(view);
  });
  it("shows sections in their own order, with what's in none first", () => {
    const task = (sectionId: string | null) => ({ status: "todo" as const, priority: 0, projectId: "p", projectName: "P", sectionId, sectionName: sectionId, assigneeId: null, assigneeName: null });
    const sections = [{ id: "z", name: "Z" }, { id: "a", name: "A" }];
    expect(groupTasks([task("a"), task(null), task("old")], "section", { sections }).map((g) => [g.label, g.items.length])).toEqual([["No section", 1], ["Z", 0], ["A", 1], ["P: old", 1]]);
  });
});
