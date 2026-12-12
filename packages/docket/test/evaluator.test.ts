import { describe, expect, it } from "vitest";
import { evaluate, parse } from "../src/logic";
import { ev, run } from "./helpers";

describe("literals, refs and lists", () => {
  it("evaluates literals", () => {
    expect(ev("42")).toBe(42);
    expect(ev("'hi'")).toBe("hi");
    expect(ev("true")).toBe(true);
    expect(ev("null")).toBe(null);
    expect(ev("[1, 'a', null]")).toEqual([1, "a", null]);
  });

  it("looks up fields, normalising missing values to null", () => {
    expect(ev("age", { age: 70 })).toBe(70);
    expect(ev("age", {})).toBe(null);
    expect(ev("x", { x: Number.NaN })).toBe(null);
    expect(ev("x", { x: Infinity })).toBe(null);
    expect(ev("x", { x: () => 1 })).toBe(null);
  });

  it("projects a column out of repeating-group rows", () => {
    const data = { deps: [{ _rowId: "a", age: 4 }, { _rowId: "b" }, { _rowId: "c", age: 12 }] };
    expect(ev("deps.age", data)).toEqual([4, null, 12]);
    expect(ev("count(deps)", data)).toBe(3);
    expect(ev("count(deps.age)", data)).toBe(2);
    expect(ev("sum(deps.age)", data)).toBe(16);
  });

  it("projects from a single row and returns null for non-row values", () => {
    expect(ev("r.a", { r: { a: 1 } })).toBe(1);
    expect(ev("x.a", { x: 5 })).toBe(null);
    expect(ev("xs.a", { xs: [1, { a: 2 }] })).toEqual([null, 2]);
  });

  it("gives $index inside a group and null outside", () => {
    expect(ev("$index + 1", {}, { index: 2 })).toBe(3);
    expect(ev("$index")).toBe(null);
  });
});

describe("null semantics", () => {
  it("comparisons with null are false, except == and != null", () => {
    expect(ev("age >= 65")).toBe(false);
    expect(ev("age < 65")).toBe(false);
    expect(ev("age == null")).toBe(true);
    expect(ev("age != null")).toBe(false);
    expect(ev("age == 3")).toBe(false);
    expect(ev("age != 3")).toBe(true);
    expect(ev("null == null")).toBe(true);
  });

  it("arithmetic with null is null", () => {
    expect(ev("a + 1")).toBe(null);
    expect(ev("1 - a")).toBe(null);
    expect(ev("a * 2")).toBe(null);
    expect(ev("-a")).toBe(null);
  });

  it("and/or treat null as false and always return booleans", () => {
    expect(ev("a and true")).toBe(false);
    expect(ev("a or true")).toBe(true);
    expect(ev("not a")).toBe(true);
    expect(ev("1 and 'x'")).toBe(true);
    expect(ev("0 or ''")).toBe(false);
  });

  it("treats null, false, 0, empty text and empty lists as false", () => {
    for (const v of [null, false, 0, "", []]) expect(ev("not x", { x: v })).toBe(true);
    for (const v of [true, 1, -1, "a", [0], { _rowId: "r" }]) expect(ev("not x", { x: v })).toBe(false);
  });

  it("produces no diagnostics for plain missing answers", () => {
    expect(run("age >= 65 and state == 'IN'").diagnostics).toEqual([]);
  });
});

describe("short-circuiting", () => {
  it("doesn't evaluate the right side of and/or when not needed", () => {
    const { value, diagnostics } = run("false and (1 / 0 > 1)");
    expect(value).toBe(false);
    expect(diagnostics).toEqual([]);
    expect(run("true or (1 / 0 > 1)").diagnostics).toEqual([]);
    expect(run("true and (1 / 0 > 1)").diagnostics).toHaveLength(1);
  });

  it("if() only evaluates the chosen branch", () => {
    expect(run("if(x > 0, 10 / x, 0)", { x: 0 })).toEqual({ value: 0, diagnostics: [] });
    expect(ev("if(x > 0, 10 / x, 0)", { x: 5 })).toBe(2);
    expect(ev("if(x, 'yes', 'no')")).toBe("no");
  });
});

describe("comparison", () => {
  it("compares numbers and text (including ISO dates)", () => {
    expect(ev("3 < 4")).toBe(true);
    expect(ev("4 <= 4")).toBe(true);
    expect(ev("5 > 4")).toBe(true);
    expect(ev("4 >= 5")).toBe(false);
    expect(ev("'2026-01-02' > '2025-12-31'")).toBe(true);
    expect(ev("end >= start", { start: "2026-03-01", end: "2026-02-28" })).toBe(false);
  });

  it("compares lists element by element", () => {
    expect(ev("x == ['a', 'b']", { x: ["a", "b"] })).toBe(true);
    expect(ev("x == ['b', 'a']", { x: ["a", "b"] })).toBe(false);
    expect(ev("x == ['a']", { x: ["a", "b"] })).toBe(false);
    expect(ev("x != ['a']", { x: "a" })).toBe(true);
  });

  it("doesn't coerce between types and reports the likely mistake", () => {
    const r = run("age == '65'", { age: 65 });
    expect(r.value).toBe(false);
    expect(r.diagnostics[0]!.message).toBe("Comparing a number with text is never equal.");
    expect(run("x == [1]", { x: 1 }).diagnostics[0]!.message).toContain("a number with a list");
  });

  it("reports ordering between mismatched types", () => {
    const r = run("age > 'ten'", { age: 3 });
    expect(r.value).toBe(false);
    expect(r.diagnostics[0]).toEqual({ message: "Can't compare a number with text.", start: 0, end: 11 });
    expect(run("true < false").diagnostics[0]!.message).toContain("yes/no");
  });

  it("compares rows by identity only", () => {
    const row = { _rowId: "a" };
    expect(ev("r == s", { r: row, s: row })).toBe(true);
    expect(ev("r == s", { r: row, s: { _rowId: "a" } })).toBe(false);
  });
});

describe("in / not in", () => {
  it("checks membership in a list", () => {
    expect(ev("state in ['IN', 'OH']", { state: "IN" })).toBe(true);
    expect(ev("state not in ['IN', 'OH']", { state: "IL" })).toBe(true);
    expect(ev("3 in [1, 2]")).toBe(false);
    expect(ev("'a' in picked", { picked: ["a", "b"] })).toBe(true);
  });

  it("checks substrings in text", () => {
    expect(ev("'@work.org' in email", { email: "a@work.org" })).toBe(true);
    expect(ev("'x' not in 'abc'")).toBe(true);
  });

  it("is false when either side is empty", () => {
    expect(ev("x in [null]")).toBe(false);
    expect(ev("'a' in xs")).toBe(false);
    expect(ev("'a' not in xs")).toBe(true);
  });

  it("reports nonsensical membership", () => {
    expect(run("1 in 'abc'").diagnostics[0]!.message).toBe("Can't look for a number inside text.");
    expect(run("1 in 5").diagnostics[0]!.message).toContain('"in" needs a list or text');
  });
});

describe("arithmetic", () => {
  it("does arithmetic", () => {
    expect(ev("1 + 2 * 3 - 4 / 2")).toBe(5);
    expect(ev("7 % 3")).toBe(1);
    expect(ev("-x + 1", { x: 3 })).toBe(-2);
  });

  it("joins text with + and formats numbers", () => {
    expect(ev("first + ' ' + last", { first: "Ada", last: "Okafor" })).toBe("Ada Okafor");
    expect(ev("'Dependent ' + ($index + 1)", {}, { index: 0 })).toBe("Dependent 1");
    expect(ev("1 + 'a'")).toBe("1a");
  });

  it("reports type errors and division by zero as null", () => {
    expect(run("true + 1")).toMatchObject({ value: null, diagnostics: [{ message: "Can't add yes/no and a number." }] });
    expect(run("'a' * 2").diagnostics[0]!.message).toBe('"*" needs two numbers, but got text and a number.');
    expect(run("1 / 0")).toMatchObject({ value: null, diagnostics: [{ message: "Division by zero." }] });
    expect(run("1 % 0").value).toBe(null);
    expect(run("-'a'").diagnostics[0]!.message).toBe("Can't make text negative.");
    expect(run("[1] + [2]").diagnostics[0]!.message).toBe("Can't add a list and a list.");
  });

  it("reports overflow instead of returning Infinity", () => {
    expect(run("1e308 * 10")).toMatchObject({ value: null, diagnostics: [{ message: "The result is too large to represent." }] });
    expect(run("1e308 + 1e308").value).toBe(null);
  });
});

describe("calls", () => {
  it("reports unknown functions and wrong arity at runtime without throwing", () => {
    expect(run("nope(1)")).toMatchObject({ value: null, diagnostics: [{ message: 'Unknown function "nope".' }] });
    expect(run("round()").diagnostics[0]!.message).toBe("round() takes 1 to 2 arguments.");
    expect(run("today(1)").diagnostics[0]!.message).toBe("today() takes no arguments.");
    expect(run("if(1, 2)").diagnostics[0]!.message).toBe("if() takes exactly 3 arguments.");
    expect(run("empty()").diagnostics[0]!.message).toBe("empty() takes exactly 1 argument.");
  });

  it("can't reach Object.prototype through function names", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      expect(run(`${name}(1)`).diagnostics[0]!.message).toBe(`Unknown function "${name}".`);
    }
  });

  it("reports diagnostics with the span of the call", () => {
    expect(run("1 + len(5)").diagnostics[0]).toMatchObject({ start: 4, end: 10 });
  });
});

describe("evaluateSource", () => {
  it("reports syntax errors as diagnostics and returns null", () => {
    expect(run("a +")).toMatchObject({ value: null, diagnostics: [{ message: "The expression ends too early." }] });
  });

  it("works without a report callback", () => {
    expect(evaluate(parse("1 / 0"), { lookup: () => null, today: "2026-01-01" })).toBe(null);
  });
});
