/** Pure selection and keyboard helpers for the Docket responses inbox. */
import type { TriageAction, TriageActionState } from "./triage-types";

export type { TriageAction, TriageActionState };

export function triageAction(key: string, state: TriageActionState): TriageAction | null {
  // Single-character shortcuts respect the device preference; Enter and Escape
  // remain native activation and selection dismissal.
  if (state.keysOn === false && key.length === 1) return null;
  switch (key) {
    case "j":
      return state.hasRows ? "next" : null;
    case "k":
      return state.hasRows ? "prev" : null;
    case "o":
    case "Enter":
      return state.hasRows ? "open" : null;
    case "x":
      return state.canEdit && state.hasRows ? "toggle" : null;
    case "e":
      return state.canEdit && (state.hasSelection || state.hasRows) ? "close" : null;
    case "a":
      return state.canEdit && (state.hasSelection || state.hasRows) ? "assign" : null;
    case "?":
      return "help";
    case "Escape":
      return state.hasSelection ? "clear" : null;
    default:
      return null;
  }
}

const INTERACTIVE_ROLES = [
  "button",
  "link",
  "checkbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "switch",
  "tab",
] as const;

const INTERACTIVE_TAGS = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);

const INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "area[href]",
  "summary",
  "input",
  "select",
  "textarea",
  "label",
  ...INTERACTIVE_ROLES.map((role) => `[role=${role}]`),
].join(", ");

/** Minimal element shape accepted by the native-activation guard. */
export interface InteractiveTargetLike {
  tagName?: string | undefined;
  getAttribute?: ((name: string) => string | null) | undefined;
  closest?: ((selector: string) => unknown) | undefined;
}

/** Whether Enter here should activate the focused native control instead of triage. */
export function isInteractiveTarget(target: InteractiveTargetLike | null | undefined): boolean {
  if (!target) return false;
  if (typeof target.closest === "function" && target.closest(INTERACTIVE_SELECTOR)) return true;
  const tag = target.tagName?.toUpperCase();
  if (tag && INTERACTIVE_TAGS.has(tag)) return true;
  if (tag === "A" || tag === "AREA") {
    const href = typeof target.getAttribute === "function" ? target.getAttribute("href") : null;
    if (href !== null) return true;
  }
  const role = typeof target.getAttribute === "function" ? target.getAttribute("role") : null;
  return role !== null && (INTERACTIVE_ROLES as readonly string[]).includes(role);
}

export function stepActive(current: number, length: number, direction: "next" | "prev"): number {
  if (length <= 0) return -1;
  if (current < 0 || current >= length) return 0;
  return direction === "next" ? Math.min(length - 1, current + 1) : Math.max(0, current - 1);
}

export function toggleSelected(selected: readonly string[], id: string, on?: boolean): string[] {
  const next = new Set(selected);
  const shouldAdd = on ?? !next.has(id);
  if (shouldAdd) next.add(id);
  else next.delete(id);
  return [...next];
}

export interface TriageTargetRow {
  id: string;
  closed: boolean;
  assigneeId?: string | null | undefined;
}

/** Selected rows if any, otherwise the active row. */
export function chooseTargets<T extends TriageTargetRow>(rows: readonly T[], activeId: string | null, selected: readonly string[]): T[] {
  const chosen = new Set(selected.filter((id) => rows.some((row) => row.id === id)));
  if (!chosen.size && activeId) chosen.add(activeId);
  return rows.filter((row) => chosen.has(row.id));
}

/** Close open targets, or reopen them when every chosen response is closed. */
export function closeIntent(targets: readonly TriageTargetRow[]): { action: "close" | "reopen"; ids: string[] } | null {
  if (!targets.length) return null;
  const closed = targets.filter((row) => row.closed);
  if (closed.length === targets.length) return { action: "reopen", ids: closed.map((row) => row.id) };
  return { action: "close", ids: targets.filter((row) => !row.closed).map((row) => row.id) };
}

export function assignableIds(targets: readonly TriageTargetRow[], currentUserId: string): string[] {
  return targets.filter((row) => row.assigneeId !== currentUserId).map((row) => row.id);
}

const DAY_MS = 86_400_000;
/** How long it has been at its stage, and how far that is past the form's target. */
export function waiting(since: Date | null, targetDays: number | null, now = new Date()): { text: string; over: string | null } | null {
  if (!since) return null;
  const days = Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS));
  const over = targetDays === null ? 0 : days - targetDays;
  const count = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  return { text: days ? count(days) : "Under a day", over: over > 0 ? `${count(over)} over` : null };
}
