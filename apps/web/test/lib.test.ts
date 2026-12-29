import { mentionToken } from "@platform/team/text";
import { describe, expect, it } from "vitest";
import { toRaw, toVisible } from "../components/mention-input";
import { addDays, addMonths, brief, dayOf, fromLocal, fullDate, localInput, monthWeeks, sayTime, validZone } from "../lib/dates";
import { splitQuote } from "../lib/quote";

describe("dates", () => {
  it("turns a wall-clock time into a moment and back", () => {
    for (const tz of ["UTC", "America/New_York", "Asia/Kolkata", "Pacific/Auckland"])
      for (const t of ["2026-01-15T09:30", "2026-07-15T23:59", "2026-12-31T00:00"]) expect(localInput(fromLocal(t, tz), tz)).toBe(t);
  });
  it("gets both sides of a clock change right", () => {
    // New York moves to summer time at 02:00 on 8 March 2026.
    expect(fromLocal("2026-03-08T01:30", "America/New_York").toISOString()).toBe("2026-03-08T06:30:00.000Z");
    expect(fromLocal("2026-03-08T03:30", "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });
  it("refuses anything that isn't a time", () => {
    expect(fromLocal("tomorrow", "UTC").getTime()).toBeNaN();
    expect(validZone("Not/AZone")).toBe("UTC");
  });
  it("writes times on either clock", () => {
    expect(["00:00", "00:05", "09:30", "12:00", "13:30", "23:59", "24:00"].map((t) => sayTime(t, "12"))).toEqual(["12:00 AM", "12:05 AM", "9:30 AM", "12:00 PM", "1:30 PM", "11:59 PM", "12:00 AM"]);
    const at = new Date("2026-12-30T18:00:00Z");
    expect(fullDate(at, "America/New_York", "12")).toBe("Wed, 30 Dec 2026, 1:00 PM");
    expect(fullDate(at, "America/New_York", "24")).toBe("Wed, 30 Dec 2026, 13:00");
    expect([brief(at, "UTC", "12", at), brief(at, "UTC", "24", at)]).toEqual(["6:00 PM", "18:00"]);
  });
  it("puts a moment on the right day", () => {
    expect(dayOf(new Date("2026-12-23T23:30:00Z"), "Asia/Tokyo")).toBe("2026-12-24");
  });
  it("covers a month with whole weeks from Monday", () => {
    const dec = monthWeeks("2026-12");
    expect(dec[0]![0]).toBe("2026-11-30");
    expect(dec.at(-1)![6]).toBe("2027-01-03");
    expect(monthWeeks("2027-02")).toHaveLength(4);
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
});

describe("mentions while typing", () => {
  const ann = mentionToken({ label: "Ann", kind: "user", id: "usr_1" });
  const annLee = mentionToken({ label: "Ann Lee", kind: "user", id: "usr_2" });
  const otherAnn = mentionToken({ label: "Ann", kind: "user", id: "usr_3" });
  it("saves back exactly what was there", () => {
    for (const raw of [`Ask ${ann} and ${annLee}.`, `${ann} or ${otherAnn}?`, "Nobody here", "ann@example.test"]) {
      const { text, tokens } = toVisible(raw);
      expect(text).not.toContain("](");
      expect(toRaw(text, tokens)).toBe(raw);
    }
  });
  it("tells people with the same name apart when adding to what's there", () => {
    const { tokens } = toVisible(ann);
    const quoted = toVisible(`${otherAnn} and ${ann}`, tokens);
    expect(toRaw(`@Ann: ${quoted.text}`, tokens)).toBe(`${ann}: ${otherAnn} and ${ann}`);
  });
  it("leaves a longer word alone", () => {
    expect(toRaw("@Anna", new Map([["Ann", ann]]))).toBe("@Anna");
  });
});

describe("quoted mail", () => {
  it("separates the reply from what it quotes", () => {
    expect(splitQuote("Yes, fine.\n\nOn Mon, 1 Dec 2026, James wrote:\n> Is that fine?\n> James")).toEqual({ body: "Yes, fine.", quote: "On Mon, 1 Dec 2026, James wrote:\n> Is that fine?\n> James" });
  });
  it("leaves mail with no quote, or answers between quotes, whole", () => {
    expect(splitQuote("Hello").quote).toBe("");
    expect(splitQuote("> one?\nYes\n> two?\nNo").quote).toBe("");
  });
});
