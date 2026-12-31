import { waiting } from "../lib/triage";
import { describe, expect, it } from "vitest";
import { customInboxSnoozeUntil, groupInbox, inboxActs, inboxSnoozeUntil, isInteractiveTarget, matchInboxKey, moveActive, toggleAll, toggleSelected } from "../lib/inbox-triage";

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
    expect(matchInboxKey({ ...base, key: "Enter" })).toEqual({ type: "open" });
    expect(matchInboxKey({ ...base, key: "Escape" })).toEqual({ type: "clear" });
    expect(matchInboxKey({ ...base, key: "z" })).toEqual({ type: "none" });
  });

  it("respects the device preference, typing guards and modifiers", () => {
    expect(matchInboxKey({ ...base, key: "j", keysOn: false })).toEqual({ type: "none" });
    expect(matchInboxKey({ ...base, key: "j", typing: true })).toEqual({ type: "none" });
    expect(matchInboxKey({ ...base, key: "Enter", typing: true })).toEqual({ type: "none" });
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

describe("inbox groups", () => {
  const n = (id: string, createdAt: string, more: { doneAt?: Date; pinned?: boolean } = {}) => ({ id, createdAt: new Date(createdAt), doneAt: null, pinned: false, ...more });
  const shape = (groups: { label: string; items: { id: string }[] }[]) => groups.map((g) => [g.label, ...g.items.map((i) => i.id)]);

  it("goes by the day on the person's own clock", () => {
    const now = new Date("2026-03-10T10:00:00Z");
    const list = [n("a", "2026-03-10T01:00:00Z"), n("b", "2026-03-09T20:00:00Z"), n("c", "2026-03-08T20:00:00Z")];
    expect(shape(groupInbox(list, "UTC", now))).toEqual([["Today", "a"], ["Yesterday", "b"], ["Earlier", "c"]]);
    // In Auckland it's already the evening of the 10th, and 20:00 UTC was that morning.
    expect(shape(groupInbox(list, "Pacific/Auckland", now))).toEqual([["Today", "a", "b"], ["Yesterday", "c"]]);
    // In Los Angeles it's 3am on the 10th, and 01:00 UTC was the evening before.
    expect(shape(groupInbox(list, "America/Los_Angeles", now))).toEqual([["Yesterday", "a", "b"], ["Earlier", "c"]]);
  });

  it("puts pinned ones under their own heading, and done ones by when they were done", () => {
    const now = new Date("2026-03-10T10:00:00Z");
    expect(shape(groupInbox([n("p", "2026-01-01T00:00:00Z", { pinned: true }), n("a", "2026-03-10T01:00:00Z")], "UTC", now))).toEqual([["Pinned", "p"], ["Today", "a"]]);
    expect(shape(groupInbox([n("d", "2026-01-01T00:00:00Z", { doneAt: now, pinned: true })], "UTC", now, true))).toEqual([["Today", "d"]]);
    expect(groupInbox([], "UTC", now)).toEqual([]);
  });

  it("offers what suits the kind of thing, to those who can do it", () => {
    const on = (kind: string, done = false) => ({ type: "mention" as const, about: { kind, done } });
    expect(inboxActs(on("task"), true)).toEqual(["complete", "reply"]);
    expect(inboxActs(on("task", true), true)).toEqual(["reply"]);
    expect(inboxActs(on("task"), false)).toEqual(["reply"]);
    expect(inboxActs(on("thread"), true)).toEqual(["archive", "reply"]);
    expect(inboxActs(on("thread"), false)).toEqual([]);
    expect(inboxActs(on("event"), true)).toEqual([]);
  });
});

describe("waiting", () => {
  const now = new Date("2026-03-10T12:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  it("says how long in days, and how far past its target", () => {
    expect(waiting(null, 2, now)).toBeNull();
    expect(waiting(ago(0.9), null, now)).toEqual({ text: "Under a day", over: null });
    expect(waiting(ago(2.9), 2, now)).toEqual({ text: "2 days", over: null });
    expect(waiting(ago(3), 2, now)).toEqual({ text: "3 days", over: "1 day over" });
    expect(waiting(ago(1), null, now)!.text).toBe("1 day");
  });
});
