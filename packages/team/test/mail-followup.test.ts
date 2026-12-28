import { describe, expect, it } from "vitest";
import { followUpAfterReply, followUpAt, followUpError, isFollowUpDue, resolveFollowUp } from "../src/mail-followup";

describe("follow-up reminders", () => {
  const now = new Date("2026-12-23T20:00:00Z");

  it("calculates the presets from now", () => {
    expect(followUpAt("1d", now)).toEqual(new Date("2026-12-24T20:00:00Z"));
    expect(followUpAt("2d", now)).toEqual(new Date("2026-12-25T20:00:00Z"));
    expect(followUpAt("3d", now)).toEqual(new Date("2026-12-26T20:00:00Z"));
    expect(followUpAt("1w", now)).toEqual(new Date("2026-12-30T20:00:00Z"));
    expect(followUpAt("soon", now)).toBeNull();
  });

  it("reads custom times and validates them", () => {
    expect(resolveFollowUp({ at: "2026-12-24T09:30" }, "UTC", now)).toEqual({ at: new Date("2026-12-24T09:30:00Z"), error: null });
    expect(resolveFollowUp({ preset: "2d" }, "UTC", now)).toEqual({ at: new Date("2026-12-25T20:00:00Z"), error: null });
    expect(resolveFollowUp({}, "UTC", now)).toEqual({ at: null, error: null });
    expect(resolveFollowUp({ preset: "custom" }, "UTC", now).error).toMatch(/date and time/i);
    expect(resolveFollowUp({ at: "2026-12-23T19:00" }, "UTC", now).error).toMatch(/future/i);
    expect(followUpError(new Date("2028-01-01T00:00:00Z"), now)).toMatch(/next year/i);
  });

  it("is due once its moment arrives", () => {
    expect(isFollowUpDue(null, now)).toBe(false);
    expect(isFollowUpDue(new Date("2026-12-23T20:00:01Z"), now)).toBe(false);
    expect(isFollowUpDue(new Date("2026-12-23T20:00:00Z"), now)).toBe(true);
    expect(isFollowUpDue(new Date("2026-12-23T19:00:00Z"), now)).toBe(true);
  });

  it("clears on an inbound reply and leaves everything alone otherwise", () => {
    const set = { remindIfNoReplyAt: new Date("2026-12-24T20:00:00Z"), remindIfNoReplySetAt: new Date("2026-12-23T20:00:00Z") };
    expect(followUpAfterReply(set, true)).toEqual({ remindIfNoReplyAt: null, remindIfNoReplySetAt: null });
    expect(followUpAfterReply(set, false)).toBeNull();
    expect(followUpAfterReply({ remindIfNoReplyAt: null, remindIfNoReplySetAt: null }, true)).toBeNull();
    expect(followUpAfterReply({ remindIfNoReplyAt: null, remindIfNoReplySetAt: now }, true)).toEqual({ remindIfNoReplyAt: null, remindIfNoReplySetAt: null });
  });
});
