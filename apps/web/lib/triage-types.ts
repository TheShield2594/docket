export type TriageAction = "next" | "prev" | "open" | "toggle" | "close" | "assign" | "clear" | "help";

export interface TriageActionState {
  canEdit: boolean;
  hasRows: boolean;
  hasSelection: boolean;
  /** Device preference for single-key shortcuts; defaults to enabled. */
  keysOn?: boolean | undefined;
}
