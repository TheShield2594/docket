import { describe, expect, it } from "vitest";
import { checkPattern } from "../src/schema";

describe("checkPattern", () => {
  it.each([
    "^[0-9]{5}$",
    "^[A-Z]{2}[0-9]{6}$",
    "^\\d{3}-\\d{4}$",
    "^(\\d{3}-){2}\\d{4}$",
    "^[a-z]+(?:-[a-z]+)?$",
    "^(?:Mr|Mrs|Ms)\\.? [A-Za-z]+$",
    "^(?<area>\\d{3})$",
    "^[(a+)+]$",
    "^\\(a+\\)+$",
    "^(abc)+$",
    "^(a|b)$",
    "^(a+)?$",
    "^.*@example\\.org$",
    "^a{2,5}?b$",
  ])("accepts %s", (pattern) => {
    expect(checkPattern(pattern)).toEqual({ ok: true });
  });

  it.each([
    ["^(a+)+$", "Nested repetition"],
    ["^(a*)*$", "Nested repetition"],
    ["^(a+){2}$", "Nested repetition"],
    ["^(\\w+\\s?)+$", "Nested repetition"],
    ["^((ab)+)+$", "Nested repetition"],
    ["^(a|ab)+$", "can't contain repetition or alternatives"],
    ["^(a|a)*b$", "can't contain repetition or alternatives"],
    ["^(a?b)+$", "can't contain repetition or alternatives"],
    ["^(a|b){1,}$", "can't contain repetition or alternatives"],
    ["(a)\\1", "Backreferences"],
    ["(?<x>a)\\k<x>", "Backreferences"],
    ["^(?=a)", "Lookahead"],
    ["^(?!a)", "Lookahead"],
    ["(?<=a)b", "Lookahead"],
    ["(?<!a)b", "Lookahead"],
    ["[", "not a valid"],
    ["a{2,1}", "not a valid"],
  ])("rejects %s", (pattern, reason) => {
    const r = checkPattern(pattern);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.reason).toContain(reason);
  });

  it("rejects long patterns", () => {
    expect(checkPattern("a".repeat(201)).ok).toBe(false);
  });
});

describe("checkPattern: optional groups", () => {
  it("allows groups that run at most once", () => {
    expect(checkPattern("^(a+){0,1}$")).toEqual({ ok: true });
    expect(checkPattern("^(a|ab){1}$")).toEqual({ ok: true });
  });

  it("still catches nesting beneath an optional group", () => {
    expect(checkPattern("^((a+)+)?$").ok).toBe(false);
  });
});
