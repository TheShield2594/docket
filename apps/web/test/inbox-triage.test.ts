import { describe, expect, it } from "vitest";
import { customInboxSnoozeUntil, inboxSnoozeUntil, isInteractiveTarget, matchInboxKey, moveActive, toggleAll, toggleSelected } from "../lib/inbox-triage";

describe("inbox snooze scheduling", () => {
  it("uses local morning and week boundaries for presets", () => {
    const now = new Date("2026-12-23T20:00:00Z"); // Thursday in Auckland
    expect(inboxSnoozeUntil("laterToday", "Pacific/Auckland", now)).toEqual(new Date("2026-12-23T23:00:00Z"));
    expect(inboxSnoozeUntil("tomorrowMorning", "Pacific/Auckland", now)).toEqual(new Date("2026-12-24T20:00:00Z"));
    expect(inboxSnoozeUntil("tomorrowMorning", "America/New_York", now)).toEqual(new Date("2026-12-24T14:00:00Z"));
    expect(inboxSnoozeUntil("nextWeek", "UTC", now)).toEqual(new Date("2026-12-28T09:00:00Z"));
    expect(inboxSnoozeUntil("never" as never, "UTC", now)).toBeNull();
  });

  it("accepts custom local datetimes and rejects malformed ones", () => {
    expect(customInboxSnoozeUntil("2027-01-05T14:30", "America/New_York")).toEqual(new Date("2027-01-05T19:30:00.000Z"));
    expect(customInboxSnoozeUntil("2027-01-05 14:30", "UTC")).toBeNull();
    expect(customInboxSnoozeUntil("not a date", "UTC")).toBeNull();
  });
});

describe("inbox triage keys", () => {
  const base = { keysOn: true, typing: false };
  it("maps j/k/x/e/u/h/Esc/o", () => {
    expect(matchInboxKey({ ...base, key: "j" })).toEqual({ type: "move", delta: 1 });
    expect(matchInboxKey({ ...base, key: "k" })).toEqual({ type: "move", delta: -1 });
    expect(matchInboxKey({ ...base, key: "x" })).toEqual({ type: "select" });
    expect(matchInboxKey({ ...base, key: "e" })).toEqual({ type: "toggleDone" });
    expect(matchInboxKey({ ...base, key: "u" })).toEqual({ type: "toggleUnread" });
    expect(matchInboxKey({ ...base, key: "h" })).toEqual({ type: "snooze", preset: "tomorrowMorning" });
    expect(matchInboxKey({ ...base, key: "o" })).toEqual({ type: "open" });
    expect(matchInboxKey({ ...base, key: "Escape" })).toEqual({ type: "clear" });
    expect(matchInboxKey({ ...base, key: "z" })).toEqual({ type: "none" });
  });

  it("respects the device preference, typing guards and modifiers", () => {
    expect(matchInboxKey({ ...base, key: "j", keysOn: false })).toEqual({ type: "none" });
    expect(matchInboxKey({ ...base, key: "j", typing: true })).toEqual({ type: "none" });
    expect(matchInboxKey({ ...base, key: "e", defaultPrevented: true })).toEqual({ type: "none" });
    expect(matchInboxKey({ ...base, key: "e", metaKey: true })).toEqual({ type: "none" });
    expect(matchInboxKey({ ...base, key: "e", ctrlKey: true })).toEqual({ type: "none" });
    expect(matchInboxKey({ ...base, key: "e", altKey: true })).toEqual({ type: "none" });
    expect(matchInboxKey({ ...base, key: "J", shiftKey: true })).toEqual({ type: "none" });
  });
});

describe("inbox selection helpers", () => {
  it("moves the active row and wraps", () => {
    expect(moveActive(0, 1, 3)).toBe(1);
    expect(moveActive(2, 1, 3)).toBe(0);
    expect(moveActive(0, -1, 3)).toBe(2);
    expect(moveActive(-1, 1, 3)).toBe(0);
    expect(moveActive(-1, -1, 3)).toBe(2);
    expect(moveActive(0, 1, 0)).toBe(-1);
  });

  it("toggles single rows and all rows", () => {
    expect(toggleSelected([], "a")).toEqual(["a"]);
    expect(toggleSelected(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleSelected(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleAll([], ["a", "b"])).toEqual(["a", "b"]);
    expect(toggleAll(["a"], ["a", "b"])).toEqual(["a", "b"]);
    expect(toggleAll(["a", "b"], ["a", "b"])).toEqual([]);
    expect(toggleAll([], [])).toEqual([]);
  });

  it("ignores keys on interactive controls, links and editable areas", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "SUMMARY", "OPTION"]) expect(isInteractiveTarget({ tagName })).toBe(true);
    expect(isInteractiveTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isInteractiveTarget({ tagName: "DIV", getAttribute: (name) => (name === "contenteditable" ? "true" : null) })).toBe(true);
    expect(isInteractiveTarget({ tagName: "DIV", getAttribute: (name) => (name === "role" ? "button" : null) })).toBe(true);
    expect(isInteractiveTarget({ tagName: "SPAN", closest: (selector) => (selector.includes("button") ? {} : null) })).toBe(true);
    expect(isInteractiveTarget({ tagName: "DIV", getAttribute: (name) => (name === "contenteditable" ? "false" : null), closest: () => null })).toBe(false);
    expect(isInteractiveTarget(null)).toBe(false);
  });
});
