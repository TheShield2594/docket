import { describe, expect, it } from "vitest";
import { daysMoved, daysOf, drawn, isOn, moment, moved, place, stretched } from "../lib/calendar-grid";

const NY = "America/New_York";
const e = (id: string, starts: string, ends: string, allDay = false) => ({ id, starts: `${starts}:00.000Z`, ends: `${ends}:00.000Z`, allDay });
const lanes = (list: ReturnType<typeof e>[], day = "2027-03-01", tz = "UTC") => place(list, day, tz).map((p) => `${p.event.id} ${p.from}-${p.to} ${p.lane + 1}/${p.lanes}`);

describe("the calendar's grid", () => {
  it("shows the days asked for", () => {
    expect(daysOf("week", "2027-03-04")).toEqual(["2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05", "2027-03-06", "2027-03-07"]);
    expect(daysOf("three", "2027-02-28")).toEqual(["2027-02-28", "2027-03-01", "2027-03-02"]);
    expect(daysOf("day", "2027-03-04")).toEqual(["2027-03-04"]);
    expect(daysOf("agenda", "2027-03-04")).toHaveLength(30);
  });

  it("puts what overlaps side by side, and nothing else", () => {
    expect(lanes([e("a", "2027-03-01T09:00", "2027-03-01T10:00"), e("b", "2027-03-01T09:30", "2027-03-01T11:00"), e("c", "2027-03-01T10:00", "2027-03-01T10:30"), e("d", "2027-03-01T11:00", "2027-03-01T12:00")])).toEqual(["a 540-600 1/2", "b 570-660 2/2", "c 600-630 1/2", "d 660-720 1/1"]);
    // Too short to read, so drawn longer, and what it then covers moves aside.
    expect(lanes([e("a", "2027-03-01T09:00", "2027-03-01T09:05"), e("b", "2027-03-01T09:15", "2027-03-01T10:00")])).toEqual(["a 540-565 1/2", "b 555-600 2/2"]);
    expect(lanes([e("x", "2027-03-01T00:00", "2027-03-02T00:00", true)])).toEqual([]);
  });

  it("splits what goes past midnight over its days", () => {
    const late = [e("l", "2027-03-01T22:00", "2027-03-02T02:00")];
    expect(lanes(late)).toEqual(["l 1320-1440 1/1"]);
    expect(lanes(late, "2027-03-02")).toEqual(["l 0-120 1/1"]);
    expect(lanes(late, "2027-03-03")).toEqual([]);
    expect(isOn(e("m", "2027-03-01T20:00", "2027-03-02T00:00"), "2027-03-02", "UTC")).toBe(false);
  });

  it("moves by the clock, over the days clocks change too", () => {
    // New York goes forward on Sunday 14 March 2027.
    const ev = e("a", "2027-03-13T15:00", "2027-03-13T16:00");
    expect(moved(ev, 2, 30, NY)).toEqual({ starts: "2027-03-15T14:30:00.000Z", ends: "2027-03-15T15:30:00.000Z" });
    expect(moved(ev, 0, -9999, NY).starts).toBe("2027-03-13T05:00:00.000Z");
    expect(moved(ev, 0, 9999, NY).starts).toBe("2027-03-14T04:45:00.000Z");
    expect(stretched(ev, 45, NY).ends).toBe("2027-03-13T16:45:00.000Z");
    expect(stretched(ev, -600, NY).ends).toBe("2027-03-13T15:15:00.000Z");
    expect(moment("2027-03-15", 570, NY).toISOString()).toBe("2027-03-15T13:30:00.000Z");
  });

  it("keeps late starts, and the second of an hour that happens twice", () => {
    expect(moved({ starts: "2027-03-01T23:50:00.000Z", ends: "2027-03-02T00:20:00.000Z" }, 1, 0, "UTC").starts).toBe("2027-03-02T23:50:00.000Z");
    // New York goes back on 7 November 2027: 01:10 to 01:40 the second time.
    const ev = { starts: "2027-11-07T06:10:00.000Z", ends: "2027-11-07T06:40:00.000Z" };
    expect(moved(ev, 0, 0, NY)).toEqual(ev);
    expect(stretched(ev, 15, NY).ends).toBe("2027-11-07T06:55:00.000Z");
    expect(moved(ev, 1, 0, NY).starts).toBe("2027-11-08T06:10:00.000Z");
  });

  it("makes an hour of a click, and what was drawn of a drag", () => {
    expect(drawn(610, 612)).toEqual([600, 660]);
    expect(drawn(610, 700)).toEqual([600, 705]);
    expect(drawn(700, 610)).toEqual([600, 705]);
    expect(drawn(1439, 1439)).toEqual([1410, 1440]);
  });
});

describe("dragging an event to another day of the month", () => {
  it("keeps its time by the clock, over a change of the clocks too", () => {
    // Clocks go forward in London on 28 March 2027.
    const e = { starts: "2027-03-26T09:00:00.000Z", ends: "2027-03-26T10:30:00.000Z", allDay: false };
    expect(daysMoved(e, "2027-03-26", "2027-03-30", "Europe/London")).toEqual({ starts: "2027-03-30T08:00:00.000Z", ends: "2027-03-30T09:30:00.000Z" });
    // Taken by its second day, it moves as far as it was dragged.
    expect(daysMoved({ ...e, ends: "2027-03-27T10:30:00.000Z" }, "2027-03-27", "2027-03-25", "Europe/London")).toEqual({ starts: "2027-03-24T09:00:00.000Z", ends: "2027-03-25T10:30:00.000Z" });
  });
  it("keeps all-day events from midnight to midnight UTC, wherever it's done", () => {
    expect(daysMoved({ starts: "2027-03-26T00:00:00.000Z", ends: "2027-03-28T00:00:00.000Z", allDay: true }, "2027-03-26", "2027-03-29", "America/New_York")).toEqual({ starts: "2027-03-29T00:00:00.000Z", ends: "2027-03-31T00:00:00.000Z" });
  });
});
