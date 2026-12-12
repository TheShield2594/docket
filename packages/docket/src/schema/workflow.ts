import type { DocketSettings } from "./form";
import type { ResponseRecord } from "./response";

/**
 * The inbox group a response belongs to: its open stage (e.g. "new", "in_review"),
 * "decided" once an outcome is recorded, or "closed". `null` while still being filled in.
 * Closed wins over decided, so a closed response keeps its outcome but leaves the open queue.
 */
export function docketGroup(r: Pick<ResponseRecord, "state" | "status" | "outcome" | "closedAt">): string | null {
  if (r.state !== "submitted") return null;
  if (r.closedAt !== null) return "closed";
  if (r.outcome !== null) return "decided";
  return r.status;
}

/** Why recording `outcome` with `reason` isn't allowed, or `null` if it is. The server checks this on every decision. */
export function decisionProblem(docket: DocketSettings, outcome: string, reason: string | null | undefined): string | null {
  if (!docket.outcomes.includes(outcome)) return `"${outcome}" isn't one of this form's outcomes.`;
  if (docket.reasonRequiredFor.includes(outcome) && (reason ?? "").trim() === "") {
    return `A reason is required to record "${outcome}".`;
  }
  return null;
}
