import { describe, expect, it } from "vitest";
import { rezone } from "../src/repeat";

describe("a repeat in another time zone", () => {
  it("is on the days it is there", () => {
    // Monday at 22:00 in New York is already Tuesday in London.
    const start = new Date("2027-01-12T03:00:00Z");
    const r = { freq: "weekly", every: 1, days: [0, 6], until: "2027-02-01" } as const;
    expect(rezone({ ...r, days: [...r.days] }, start, "America/New_York", "Europe/London")).toEqual({ freq: "weekly", every: 1, days: [0, 1], until: "2027-02-02" });
    expect(rezone({ ...r, days: [...r.days] }, start, "America/New_York", "America/New_York")).toEqual(r);
  });
});
