import { describe, expect, it } from "vitest";
import { isSendDue, resolveSchedule, sendAtError, sendLaterAt, undoDeadline, undoWindow, UNDO_SEND_MS } from "../src/mail-schedule";

describe("scheduled send", () => {
  const now = new Date("2026-12-23T20:00:00Z");

  it("puts presets where the person is", () => {
    expect(sendLaterAt("later", "Pacific/Auckland", now)).toEqual(new Date("2026-12-23T23:00:00Z"));
    expect(sendLaterAt("tomorrow", "Pacific/Auckland", now)).toEqual(new Date("2026-12-24T20:00:00Z"));
    expect(sendLaterAt("tomorrow", "America/New_York", now)).toEqual(new Date("2026-12-24T14:00:00Z"));
    expect(sendLaterAt("week", "UTC", now)).toEqual(new Date("2026-12-28T09:00:00Z"));
    expect(sendLaterAt("never", "UTC", now)).toBeNull();
  });

  it("takes next week to be the Monday after this one", () => {
    expect(sendLaterAt("week", "UTC", new Date("2026-12-28T08:00:00Z"))).toEqual(new Date("2027-01-04T09:00:00Z"));
    expect(sendLaterAt("week", "UTC", new Date("2026-12-27T08:00:00Z"))).toEqual(new Date("2026-12-28T09:00:00Z"));
  });

  it("reads a custom local time, a preset or nothing", () => {
    expect(resolveSchedule({ at: "2026-12-24T09:30" }, "UTC", now)).toEqual({ sendAt: new Date("2026-12-24T09:30:00Z"), error: null });
    expect(resolveSchedule({ preset: "tomorrow" }, "UTC", now)).toEqual({ sendAt: new Date("2026-12-24T09:00:00Z"), error: null });
    expect(resolveSchedule({}, "UTC", now)).toEqual({ sendAt: null, error: null });
    expect(resolveSchedule({ preset: "custom" }, "UTC", now).error).toMatch(/date and time/i);
  });

  it("refuses times in the past, nonsense and far-off times", () => {
    expect(resolveSchedule({ at: "2026-12-23T19:59" }, "UTC", now).error).toMatch(/future/i);
    expect(resolveSchedule({ at: "not a time" }, "UTC", now).error).toMatch(/date and time/i);
    expect(resolveSchedule({ at: "2030-01-01T09:00" }, "UTC", now).error).toMatch(/next year/i);
    expect(sendAtError(new Date("2026-12-24T09:00:00Z"), now)).toBeNull();
  });

  it("only treats due or unscheduled messages as ready to go", () => {
    expect(isSendDue(null, now)).toBe(true);
    expect(isSendDue(new Date("2026-12-23T19:59:59Z"), now)).toBe(true);
    expect(isSendDue(new Date("2026-12-23T20:00:00Z"), now)).toBe(true);
    expect(isSendDue(new Date("2026-12-23T20:00:01Z"), now)).toBe(false);
  });

  it("counts down the undo window and settles at zero", () => {
    const deadline = undoDeadline(now.getTime());
    expect(deadline).toBe(now.getTime() + UNDO_SEND_MS);
    expect(undoWindow(deadline, now.getTime())).toMatchObject({ remainingMs: 7000, remainingSeconds: 7, expired: false });
    expect(undoWindow(deadline, now.getTime() + 6500)).toMatchObject({ remainingMs: 500, remainingSeconds: 1, expired: false });
    expect(undoWindow(deadline, now.getTime() + 7000)).toMatchObject({ remainingMs: 0, remainingSeconds: 0, fraction: 0, expired: true });
    expect(undoWindow(deadline, now.getTime() + 9000).expired).toBe(true);
  });
});
