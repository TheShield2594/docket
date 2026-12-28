import { describe, expect, it } from "vitest";
import { snoozeUntil } from "@platform/team/snooze";

describe("snoozing", () => {
  it("means mornings where the person is", () => {
    // Already Thursday in Auckland.
    const now = new Date("2026-12-23T20:00:00Z");
    expect(snoozeUntil("later", "Pacific/Auckland", now)).toEqual(new Date("2026-12-23T23:00:00Z"));
    expect(snoozeUntil("tomorrow", "Pacific/Auckland", now)).toEqual(new Date("2026-12-24T20:00:00Z"));
    expect(snoozeUntil("tomorrow", "America/New_York", now)).toEqual(new Date("2026-12-24T14:00:00Z"));
    expect(snoozeUntil("week", "UTC", now)).toEqual(new Date("2026-12-28T09:00:00Z"));
    expect(snoozeUntil("never", "UTC", now)).toBeNull();
  });
  it("takes next week to be the Monday after this one", () => {
    expect(snoozeUntil("week", "UTC", new Date("2026-12-28T08:00:00Z"))).toEqual(new Date("2027-01-04T09:00:00Z"));
    expect(snoozeUntil("week", "UTC", new Date("2026-12-27T08:00:00Z"))).toEqual(new Date("2026-12-28T09:00:00Z"));
  });
});
