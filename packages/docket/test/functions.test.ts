import { describe, expect, it } from "vitest";
import { addToDate, daysBetween, formatDate, parseDate, todayIn, yearsBetween } from "../src/logic";
import { ev, run } from "./helpers";

const msg = (src: string, data: Record<string, unknown> = {}) => run(src, data).diagnostics[0]?.message;

describe("empty / len / count", () => {
  it("empty()", () => {
    expect(ev("empty(x)")).toBe(true);
    expect(ev("empty('')")).toBe(true);
    expect(ev("empty([])")).toBe(true);
    expect(ev("empty(0)")).toBe(false);
    expect(ev("empty(false)")).toBe(false);
    expect(ev("empty(' ')")).toBe(false);
  });

  it("len()", () => {
    expect(ev("len('abc')")).toBe(3);
    expect(ev("len([1, 2])")).toBe(2);
    expect(ev("len(x)")).toBe(0);
    expect(msg("len(3)")).toBe("len() needs text or a list, but got a number.");
  });

  it("count() counts non-empty items", () => {
    expect(ev("count([1, null, 3])")).toBe(2);
    expect(ev("count(x)")).toBe(0);
    expect(ev("count('a')")).toBe(1);
  });
});

describe("aggregates", () => {
  it("sum/min/max/avg over a list, skipping empty values", () => {
    const data = { xs: [3, null, 1, 8] };
    expect(ev("sum(xs)", data)).toBe(12);
    expect(ev("min(xs)", data)).toBe(1);
    expect(ev("max(xs)", data)).toBe(8);
    expect(ev("avg(xs)", data)).toBe(4);
  });

  it("accept several arguments, including lists", () => {
    expect(ev("max(a, b)", { a: 2, b: 5 })).toBe(5);
    expect(ev("sum(1, [2, 3], 4)")).toBe(10);
    expect(ev("min(4, null, 2)")).toBe(2);
  });

  it("handle empty input", () => {
    expect(ev("sum([])")).toBe(0);
    expect(ev("sum(x)")).toBe(0);
    expect(ev("min([])")).toBe(null);
    expect(ev("max([null])")).toBe(null);
    expect(ev("avg([])")).toBe(null);
  });

  it("report non-numbers", () => {
    expect(msg("sum([1, 'a'])")).toBe("sum() needs numbers, but got text.");
    expect(run("avg(['a'])").value).toBe(null);
    expect(run("min([true])").value).toBe(null);
    expect(run("max(['x'])").value).toBe(null);
  });
});

describe("number functions", () => {
  it("round()", () => {
    expect(ev("round(2.5)")).toBe(3);
    expect(ev("round(1.005, 2)")).toBe(1.01);
    expect(ev("round(1234.5678, 2)")).toBe(1234.57);
    expect(ev("round(-2.5)")).toBe(-3);
    expect(ev("round(x, 2)")).toBe(null);
    expect(ev("round(800, 2)")).toBe(800);
    expect(msg("round(1, 1.5)")).toBe("round() can keep 0 to 10 decimal places.");
    expect(msg("round(1, 11)")).toBe("round() can keep 0 to 10 decimal places.");
    expect(msg("round('a')")).toBe("round() needs a number, but got text.");
  });

  it("floor/ceil/abs", () => {
    expect(ev("floor(2.7)")).toBe(2);
    expect(ev("ceil(2.1)")).toBe(3);
    expect(ev("abs(-4)")).toBe(4);
    expect(ev("abs(x)")).toBe(null);
    expect(msg("floor('1')")).toBe("floor() needs a number, but got text.");
  });
});

describe("text functions", () => {
  it("lower/upper/trim", () => {
    expect(ev("lower('AbC')")).toBe("abc");
    expect(ev("upper('abc')")).toBe("ABC");
    expect(ev("trim('  a ')")).toBe("a");
    expect(ev("upper(x)")).toBe(null);
    expect(msg("trim(1)")).toBe("trim() needs text, but got a number.");
  });

  it("contains()", () => {
    expect(ev("contains(picked, 'b')", { picked: ["a", "b"] })).toBe(true);
    expect(ev("contains(picked, 'z')", { picked: ["a"] })).toBe(false);
    expect(ev("contains('hello', 'ell')")).toBe(true);
    expect(ev("contains(x, 'a')")).toBe(false);
    expect(ev("contains('a', x)")).toBe(false);
    expect(msg("contains('a', 1)")).toBe("contains() can only look for text inside text, not a number.");
    expect(msg("contains(1, 1)")).toBe("contains() needs a list or text, but got a number.");
  });

  it("matches()", () => {
    expect(ev("matches(zip, '^[0-9]{5}$')", { zip: "46201" })).toBe(true);
    expect(ev("matches(zip, '^[0-9]{5}$')", { zip: "4620" })).toBe(false);
    expect(ev("matches(zip, '^a')")).toBe(false);
    expect(msg("matches(1, 'a')")).toBe("matches() needs text, but got a number.");
    expect(msg("matches('a', p)", { p: 1 })).toBe("matches() needs a pattern in quotes.");
    expect(msg("matches('aaaa', '(a+)+$')")).toContain("Nested repetition");
    expect(msg("matches(s, 'a')", { s: "a".repeat(5001) })).toContain("up to 5000 characters");
  });
});

describe("date functions", () => {
  it("today() uses the environment's date", () => {
    expect(ev("today()")).toBe("2026-12-11");
  });

  it("years_between() counts whole years, as for ages", () => {
    expect(ev("years_between('1958-03-14', today())")).toBe(68);
    expect(ev("years_between('2000-12-11', '2026-12-11')")).toBe(26);
    expect(ev("years_between('2000-12-12', '2026-12-11')")).toBe(25);
    expect(ev("years_between('2004-02-29', '2025-02-28')")).toBe(20);
    expect(ev("years_between('2004-02-29', '2025-03-01')")).toBe(21);
    expect(ev("years_between('2026-12-11', '2000-12-12')")).toBe(-25);
    expect(ev("years_between(dob, today())")).toBe(null);
  });

  it("days_between()", () => {
    expect(ev("days_between('2026-02-27', '2026-03-01')")).toBe(2);
    expect(ev("days_between('2024-02-27', '2024-03-01')")).toBe(3);
    expect(ev("days_between('2026-03-29', '2026-03-28')")).toBe(-1);
    expect(ev("days_between('2026-03-07', '2026-03-09')")).toBe(2); // across a US DST change
  });

  it("date_add()", () => {
    expect(ev("date_add('2026-12-30', 5, 'days')")).toBe("2027-01-04");
    expect(ev("date_add('2026-01-31', 1, 'months')")).toBe("2026-02-28");
    expect(ev("date_add('2024-01-31', 1, 'months')")).toBe("2024-02-29");
    expect(ev("date_add('2026-03-31', -1, 'months')")).toBe("2026-02-28");
    expect(ev("date_add('2026-01-15', -13, 'months')")).toBe("2024-12-15");
    expect(ev("date_add('2024-02-29', 1, 'years')")).toBe("2025-02-28");
    expect(ev("date_add(d, 1, 'days')")).toBe(null);
    expect(msg("date_add('2026-01-01', 1.5, 'days')")).toBe("date_add() needs a whole number to add.");
    expect(msg("date_add('2026-01-01', 1, 'weeks')")).toBe('date_add() unit must be "days", "months" or "years".');
    expect(msg("date_add('9999-12-31', 1, 'days')")).toBe("date_add() went outside the years 1–9999.");
  });

  it("reports values that aren't dates", () => {
    expect(msg("days_between('2026-02-30', today())")).toBe('days_between() needs a date (YYYY-MM-DD), but got "2026-02-30".');
    expect(msg("years_between(5, today())")).toBe("years_between() needs a date (YYYY-MM-DD), but got a number.");
  });
});

describe("date helpers", () => {
  it("parseDate validates real calendar dates", () => {
    expect(parseDate("2024-02-29")).toEqual({ y: 2024, m: 2, d: 29 });
    expect(parseDate("2025-02-29")).toBe(null);
    expect(parseDate("2025-13-01")).toBe(null);
    expect(parseDate("2025-00-10")).toBe(null);
    expect(parseDate("2025-1-1")).toBe(null);
    expect(parseDate("0004-02-29")).toEqual({ y: 4, m: 2, d: 29 });
  });

  it("handles years before 100 without mapping them to the 1900s", () => {
    expect(formatDate(addToDate({ y: 50, m: 12, d: 31 }, 1, "days"))).toBe("0051-01-01");
    expect(daysBetween({ y: 99, m: 1, d: 1 }, { y: 100, m: 1, d: 1 })).toBe(365);
    expect(yearsBetween({ y: 1, m: 6, d: 1 }, { y: 2001, m: 6, d: 1 })).toBe(2000);
  });

  it("todayIn() uses the form's time zone", () => {
    const instant = new Date("2026-12-11T03:00:00Z");
    expect(todayIn("America/Indiana/Indianapolis", instant)).toBe("2026-12-10");
    expect(todayIn("Europe/London", instant)).toBe("2026-12-11");
    expect(todayIn("Pacific/Auckland", new Date("2026-12-11T12:00:00Z"))).toBe("2026-12-12");
  });
});
