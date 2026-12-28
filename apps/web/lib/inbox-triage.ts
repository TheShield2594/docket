/** Pure inbox snooze presets and keyboard/selection helpers. No DOM imports. */
import type { NotificationType } from "@platform/team/notices";
import { addDays, dayOf, fromLocal } from "@platform/team/time";
import { snoozeUntil } from "@platform/team/snooze";

export const INBOX_SNOOZE_PRESETS = [
  { id: "laterToday", label: "Later today", choice: "later" },
  { id: "tomorrowMorning", label: "Tomorrow morning", choice: "tomorrow" },
  { id: "nextWeek", label: "Next week", choice: "week" },
] as const;

export type InboxSnoozePreset = (typeof INBOX_SNOOZE_PRESETS)[number]["id"];

/** When an inbox snooze preset wakes up, in the person's time zone. */
export function inboxSnoozeUntil(preset: InboxSnoozePreset, tz: string, now = new Date()): Date | null {
  const found = INBOX_SNOOZE_PRESETS.find((p) => p.id === preset);
  return found ? snoozeUntil(found.choice, tz, now) : null;
}

/** When a custom `YYYY-MM-DDTHH:MM` snooze input wakes up, in the person's time zone. */
export function customInboxSnoozeUntil(value: string, tz: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const at = fromLocal(value, tz);
  return Number.isNaN(at.getTime()) ? null : at;
}

export interface InboxKeyInput {
  key: string;
  metaKey?: boolean | undefined;
  ctrlKey?: boolean | undefined;
  altKey?: boolean | undefined;
  shiftKey?: boolean | undefined;
  defaultPrevented?: boolean | undefined;
  /** True while focus is in a field, button, link, select or editable area. */
  typing?: boolean | undefined;
  /** The device preference for single-key shortcuts. */
  keysOn?: boolean | undefined;
}

export type InboxKeyAction =
  | { type: "move"; delta: 1 | -1 }
  | { type: "select" }
  | { type: "toggleDone" }
  | { type: "toggleUnread" }
  | { type: "snooze"; preset: "tomorrowMorning" }
  | { type: "open" }
  | { type: "clear" }
  | { type: "none" };

/** Resolves an inbox keydown into a triage action, guarding fields and modifiers. */
export function matchInboxKey(input: InboxKeyInput): InboxKeyAction {
  if (input.defaultPrevented || !input.keysOn || input.typing) return { type: "none" };
  if (input.metaKey || input.ctrlKey || input.altKey) return { type: "none" };
  if (input.key === "Escape") return { type: "clear" };
  if (input.shiftKey) return { type: "none" };
  const key = input.key.toLowerCase();
  if (key === "j") return { type: "move", delta: 1 };
  if (key === "k") return { type: "move", delta: -1 };
  if (key === "x") return { type: "select" };
  if (key === "e") return { type: "toggleDone" };
  if (key === "u") return { type: "toggleUnread" };
  if (key === "h") return { type: "snooze", preset: "tomorrowMorning" };
  if (key === "o" || key === "enter") return { type: "open" };
  return { type: "none" };
}

/** Moves the active row in a list, wrapping at both ends. */
export function moveActive(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}

/** Adds or removes an ID from a selection, keeping list order. */
export function toggleSelected(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
}

/** Selects every ID when not all are chosen, otherwise clears the selection. */
export function toggleAll(selected: readonly string[], ids: readonly string[]): string[] {
  const set = new Set(selected);
  return ids.length > 0 && ids.every((id) => set.has(id)) ? [] : [...ids];
}

/** Element shape for the interactive-target guard, so tests need no DOM. */
export interface InteractiveTargetLike {
  tagName?: string | undefined;
  isContentEditable?: boolean | undefined;
  getAttribute?: ((name: string) => string | null) | undefined;
  closest?: ((selector: string) => unknown) | undefined;
}

const INTERACTIVE = [
  "input",
  "textarea",
  "select",
  "button",
  "a[href]",
  "summary",
  "option",
  "[contenteditable=true]",
  "[contenteditable='']",
  "[role=button]",
  "[role=textbox]",
  "[role=checkbox]",
  "[role=link]",
].join(", ");

/** True when triage keys must stay out of the way of a control or text field. */
export function isInteractiveTarget(target: InteractiveTargetLike | null | undefined): boolean {
  if (!target) return false;
  const tag = target.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "A" || tag === "OPTION" || tag === "SUMMARY") return true;
  if (target.isContentEditable) return true;
  if (typeof target.getAttribute === "function") {
    const editable = target.getAttribute("contenteditable");
    if (editable !== null && editable !== "false") return true;
    const role = target.getAttribute("role");
    if (role && ["button", "textbox", "checkbox", "link", "combobox"].includes(role)) return true;
  }
  return typeof target.closest === "function" && Boolean(target.closest(INTERACTIVE));
}

/** What's needed of a notification to group it and to know what can be done about it. */
interface Listed {
  createdAt: Date;
  doneAt: Date | null;
  pinned: boolean;
}
export interface InboxGroup<T> {
  label: "Pinned" | "Today" | "Yesterday" | "Earlier";
  items: T[];
}

/** Puts a list under headings, by the day on this person's clock. The order stays as it was. */
export function groupInbox<T extends Listed>(items: readonly T[], tz: string, now: Date, done = false): InboxGroup<T>[] {
  const today = dayOf(now, tz);
  const yesterday = addDays(today, -1);
  const groups: InboxGroup<T>[] = [];
  for (const n of items) {
    const day = dayOf((done && n.doneAt) || n.createdAt, tz);
    const label = n.pinned && !done ? "Pinned" : day >= today ? "Today" : day === yesterday ? "Yesterday" : "Earlier";
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(n);
    else groups.push({ label, items: [n] });
  }
  return groups;
}

export type InboxAct = "complete" | "archive" | "reply";
export const INBOX_ACT_LABEL: Record<InboxAct, string> = { complete: "Finish task", archive: "Archive mail", reply: "Reply" };

/** What can be done about a notification without opening it. `canAct` is whether this person may change the thing itself. */
export function inboxActs(n: { type: NotificationType; about: { kind: string; done?: boolean | undefined } }, canAct: boolean): InboxAct[] {
  switch (n.about.kind) {
    case "task":
      return [...(canAct && !n.about.done ? (["complete"] as const) : []), "reply"];
    case "thread":
      return canAct ? ["archive", "reply"] : [];
    case "message":
    case "channel":
    case "note":
      return ["reply"];
    default:
      return [];
  }
}
