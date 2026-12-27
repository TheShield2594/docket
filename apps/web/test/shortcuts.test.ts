import { describe, expect, it } from "vitest";
import {
  CREATE_KEYS,
  CREATE_LABELS,
  GO_KEYS,
  GO_LABELS,
  isTypingTarget,
  matchShortcut,
  pendingShortcutPrefix,
  setPendingShortcutPrefix,
  setShortcutsEnabled,
  shortcutsEnabled,
} from "../lib/shortcuts";

describe("global keyboard shortcut parser", () => {
  it("maps every required app and create action", () => {
    expect(GO_KEYS).toMatchObject({
      h: "/today",
      i: "/inbox",
      m: "/mail",
      t: "/tasks",
      n: "/notes",
      w: "/canvas",
      c: "/chat",
      l: "/calendar",
      p: "/contacts",
      o: "/contacts/companies",
      d: "/docket/responses",
    });
    expect(CREATE_KEYS).toMatchObject({
      t: "/tasks/new",
      n: "/notes?new=1",
      w: "/canvas?new=1",
      m: "/mail/new",
      e: "/calendar/new",
      p: "/contacts?new=1",
    });
    expect(Object.keys(GO_KEYS).every((key) => Boolean(GO_LABELS[key]))).toBe(true);
    expect(Object.keys(CREATE_KEYS).every((key) => Boolean(CREATE_LABELS[key]))).toBe(true);
  });

  it("opens the palette with Cmd+K or Ctrl+K anywhere, including while typing", () => {
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
      expect(matchShortcut({ key: "k", ...modifier })).toEqual({ type: "open-palette" });
      expect(matchShortcut({ key: "K", ...modifier, typing: true, keysOn: true })).toEqual({ type: "open-palette" });
      expect(matchShortcut({ key: "k", ...modifier, typing: true, keysOn: false })).toEqual({ type: "open-palette" });
    }
    expect(matchShortcut({ key: "k", metaKey: true, shiftKey: true })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "k", ctrlKey: true, altKey: true })).toEqual({ type: "none" });
  });

  it("opens the palette with / and the shortcut sheet with ?", () => {
    expect(matchShortcut({ key: "/", keysOn: true })).toEqual({ type: "open-palette" });
    expect(matchShortcut({ key: "?", keysOn: true })).toEqual({ type: "open-help" });
    expect(matchShortcut({ key: "/", keysOn: true, typing: true })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "?", keysOn: true, typing: true })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "?", keysOn: false })).toEqual({ type: "none" });
  });

  it("recognises g and c leaders and resolves the second key", () => {
    expect(matchShortcut({ key: "g", keysOn: true })).toEqual({ type: "leader", prefix: "go" });
    expect(matchShortcut({ key: "c", keysOn: true })).toEqual({ type: "leader", prefix: "create" });
    expect(matchShortcut({ key: "l", keysOn: true, prefix: "go" })).toEqual({ type: "navigate", href: "/calendar", key: "l" });
    expect(matchShortcut({ key: "d", keysOn: true, prefix: "go" })).toEqual({ type: "navigate", href: "/docket/responses", key: "d" });
    expect(matchShortcut({ key: "t", keysOn: true, prefix: "create" })).toEqual({ type: "navigate", href: "/tasks/new", key: "t" });
    expect(matchShortcut({ key: "i", keysOn: true, prefix: "create" })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "G", keysOn: true })).toEqual({ type: "leader", prefix: "go" });
  });

  it("ignores shortcuts in fields, after preventDefault, or with modifiers", () => {
    expect(matchShortcut({ key: "g", keysOn: true, typing: true })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "l", keysOn: true, prefix: "go", typing: true })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "/", keysOn: true, defaultPrevented: true })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "g", keysOn: true, altKey: true })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "g", keysOn: false })).toEqual({ type: "none" });
    expect(matchShortcut({ key: "g", keysOn: true, shiftKey: true })).toEqual({ type: "none" });
  });
});

describe("shared shortcut runtime state", () => {
  it("tracks the device preference and pending leader prefix for other listeners", () => {
    try {
      setPendingShortcutPrefix("create");
      expect(pendingShortcutPrefix()).toBe("create");
      setPendingShortcutPrefix(null);
      expect(pendingShortcutPrefix()).toBeNull();
      setShortcutsEnabled(false);
      expect(shortcutsEnabled()).toBe(false);
    } finally {
      setPendingShortcutPrefix(null);
      setShortcutsEnabled(true);
    }
  });
});

describe("typing target guard", () => {
  it("treats form fields, contenteditable, textboxes and the note editor as typing", () => {
    expect(isTypingTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTypingTarget({ tagName: "textarea" })).toBe(true);
    expect(isTypingTarget({ tagName: "SELECT" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", getAttribute: (name) => (name === "contenteditable" ? "true" : null) })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", getAttribute: (name) => (name === "role" ? "textbox" : null) })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", className: "cm-content" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", className: "cm-editor cm-focused" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", closest: (selector) => (selector.includes(".cm-editor") ? {} : null) })).toBe(true);
  });

  it("lets shortcuts fire on ordinary controls and page text", () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({ tagName: "DIV" })).toBe(false);
    expect(isTypingTarget({ tagName: "BUTTON", className: "quiet" })).toBe(false);
    expect(isTypingTarget({ tagName: "DIV", closest: () => null })).toBe(false);
    expect(isTypingTarget({ tagName: "DIV", getAttribute: (name) => (name === "contenteditable" ? "false" : null) })).toBe(false);
  });
});
