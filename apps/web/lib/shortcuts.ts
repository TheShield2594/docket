/** Keyboard shortcuts shared by the global workspace shell and tests. No DOM imports. */

export type LeaderPrefix = "go" | "create";

let shortcutsOn = true;
let pendingPrefix: LeaderPrefix | null = null;

/** Whether single-key shortcuts are enabled on this device. */
export function shortcutsEnabled(): boolean {
  return shortcutsOn;
}

export function setShortcutsEnabled(on: boolean): void {
  shortcutsOn = on;
}

/** Leader key waiting for its second key in the global shortcut listener. */
export function pendingShortcutPrefix(): LeaderPrefix | null {
  return pendingPrefix;
}

export function setPendingShortcutPrefix(prefix: LeaderPrefix | null): void {
  pendingPrefix = prefix;
}

/** `g` then one of these opens an app. */
export const GO_KEYS: Readonly<Record<string, string>> = {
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
};

export const GO_LABELS: Readonly<Record<string, string>> = {
  h: "Today",
  i: "Inbox",
  m: "Mail",
  t: "Tasks",
  n: "Notes",
  w: "Canvas",
  c: "Chat",
  l: "Calendar",
  p: "Contacts",
  o: "Companies",
  d: "Responses",
};

/** `c` then one of these starts something new. */
export const CREATE_KEYS: Readonly<Record<string, string>> = {
  t: "/tasks/new",
  n: "/notes?new=1",
  w: "/canvas?new=1",
  m: "/mail/new",
  e: "/calendar/new",
  p: "/contacts?new=1",
};

export const CREATE_LABELS: Readonly<Record<string, string>> = {
  t: "New task",
  n: "New note",
  w: "New canvas",
  m: "New mail",
  e: "New event",
  p: "New contact",
};

export interface ShortcutInput {
  key: string;
  metaKey?: boolean | undefined;
  ctrlKey?: boolean | undefined;
  altKey?: boolean | undefined;
  shiftKey?: boolean | undefined;
  defaultPrevented?: boolean | undefined;
  /** True while focus is in a text field, contenteditable, or code editor. */
  typing?: boolean | undefined;
  keysOn?: boolean | undefined;
  prefix?: LeaderPrefix | null | undefined;
}

export type ShortcutMatch =
  | { type: "open-palette" }
  | { type: "open-help" }
  | { type: "leader"; prefix: LeaderPrefix }
  | { type: "navigate"; href: string; key: string }
  | { type: "none" };

/**
 * Resolves one keydown into a shell action. Modifier-only and typing guards
 * live here so the browser component and tests agree on every branch.
 */
export function matchShortcut(input: ShortcutInput): ShortcutMatch {
  const key = input.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;

  // Cmd+K / Ctrl+K works everywhere, including inside a search field.
  if ((input.metaKey || input.ctrlKey) && !input.altKey && !input.shiftKey && lower === "k") {
    return { type: "open-palette" };
  }

  if (input.defaultPrevented) return { type: "none" };
  if (!input.keysOn || input.typing) return { type: "none" };
  if (input.metaKey || input.ctrlKey || input.altKey) return { type: "none" };

  if (input.prefix) {
    const table = input.prefix === "go" ? GO_KEYS : CREATE_KEYS;
    const href = table[lower];
    return href ? { type: "navigate", href, key: lower } : { type: "none" };
  }

  if (lower === "/") return { type: "open-palette" };
  if (key === "?") return { type: "open-help" };
  if (lower === "g" && !input.shiftKey) return { type: "leader", prefix: "go" };
  if (lower === "c" && !input.shiftKey) return { type: "leader", prefix: "create" };
  return { type: "none" };
}

/** Minimal element shape accepted by the input guard so tests need no DOM. */
export interface TypingTargetLike {
  tagName?: string | undefined;
  isContentEditable?: boolean | undefined;
  className?: string | undefined;
  getAttribute?: ((name: string) => string | null) | undefined;
  closest?: ((selector: string) => unknown) | undefined;
}

const TYPING_SELECTOR = [
  "input",
  "textarea",
  "select",
  "[contenteditable=true]",
  "[contenteditable='']",
  "[role=textbox]",
  ".cm-editor",
  ".cm-content",
  ".bd",
].join(", ");

/** Whether typing a letter here should stay text instead of firing a shortcut. */
export function isTypingTarget(target: TypingTargetLike | null | undefined): boolean {
  if (!target) return false;
  const tag = target.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  if (typeof target.getAttribute === "function") {
    const editable = target.getAttribute("contenteditable");
    if (editable !== null && editable !== "false") return true;
    if (target.getAttribute("role") === "textbox") return true;
  }
  if (typeof target.closest === "function" && target.closest(TYPING_SELECTOR)) return true;
  const className = target.className ?? "";
  return /(?:^|\s)(?:cm-editor|cm-content|bd)(?:\s|$)/.test(className);
}
