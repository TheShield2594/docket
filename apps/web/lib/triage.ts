/** Pure selection and keyboard helpers for the Docket responses inbox. */
import type { TriageAction, TriageActionState } from "./triage-types";

export type { TriageAction, TriageActionState };

export function triageAction(key: string, state: TriageActionState): TriageAction | null {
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
