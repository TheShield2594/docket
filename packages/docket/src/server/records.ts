import type { ResponseRecord } from "../schema/response";
import type { NewResponseRow, ResponseRow } from "./db/schema";

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const date = (s: string | null): Date | null => (s ? new Date(s) : null);

/** A `docket_responses` row as the portable response record (§3 of the schema proposal). */
export function toResponseRecord(row: ResponseRow): ResponseRecord {
  return {
    id: row.id,
    formId: row.formId,
    formVersion: row.formVersion,
    workspaceId: row.workspaceId,
    state: row.state,
    status: row.status,
    outcome: row.outcome,
    outcomeReason: row.outcomeReason,
    closedAt: iso(row.closedAt),
    assigneeId: row.assigneeId,
    revision: row.revision,
    data: row.data,
    participants: row.participants,
    meta: {
      startedAt: row.startedAt.toISOString(),
      submittedAt: iso(row.submittedAt),
      lastSavedAt: row.lastSavedAt.toISOString(),
      lastPageId: row.lastPageId,
      prefilledFields: row.prefilledFields,
      redactedFields: row.redactedFields,
      overLimit: row.overLimit,
    },
  };
}

/** The reverse of `toResponseRecord`, for inserts and JSON import. */
export function fromResponseRecord(r: ResponseRecord): NewResponseRow {
  return {
    id: r.id,
    formId: r.formId,
    formVersion: r.formVersion,
    workspaceId: r.workspaceId,
    state: r.state,
    status: r.status,
    outcome: r.outcome,
    outcomeReason: r.outcomeReason,
    closedAt: date(r.closedAt),
    assigneeId: r.assigneeId,
    revision: r.revision,
    data: r.data,
    participants: r.participants,
    startedAt: new Date(r.meta.startedAt),
    submittedAt: date(r.meta.submittedAt),
    lastSavedAt: new Date(r.meta.lastSavedAt),
    lastPageId: r.meta.lastPageId,
    prefilledFields: r.meta.prefilledFields,
    redactedFields: r.meta.redactedFields,
    overLimit: r.meta.overLimit,
  };
}
