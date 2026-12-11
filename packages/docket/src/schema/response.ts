import { z } from "zod";

/** A reference to an uploaded file on platform storage. */
export const fileRefSchema = z.strictObject({
  fileId: z.string().min(1).max(200),
  name: z.string().min(1).max(500),
  size: z.int().min(0),
  mimeType: z.string().min(1).max(200),
});
export type FileRef = z.infer<typeof fileRefSchema>;

/** A scalar or list answer to a non-group field. */
export type LeafValue = string | number | boolean | string[] | FileRef[];

/** One row of a repeating group: child answers keyed by field ID, plus a stable row ID. */
export type Row = { _rowId: string } & { [fieldId: string]: LeafValue | string };

export type AnswerValue = LeafValue | Row[];

/**
 * Response answers keyed by field ID. Unanswered fields are absent, never `null`.
 * Pages and sections don't appear: they're layout only.
 */
export type ResponseData = { [fieldId: string]: AnswerValue };

export const responseStateSchema = z.enum(["partial", "submitted"]);
export type ResponseState = z.infer<typeof responseStateSchema>;

export const participantSchema = z.strictObject({
  id: z.string().min(1),
  /** v1 always "respondent". Later: "signer", "reviewer", … */
  role: z.string().min(1).max(64),
  userId: z.string().nullable(),
  email: z.string().nullable(),
  /** Later: the field IDs this participant may fill. `null` means all. */
  fieldScope: z.array(z.string()).nullable(),
});
export type Participant = z.infer<typeof participantSchema>;

export const responseMetaSchema = z.strictObject({
  startedAt: z.iso.datetime(),
  submittedAt: z.iso.datetime().nullable(),
  lastSavedAt: z.iso.datetime(),
  lastPageId: z.string().nullable(),
  prefilledFields: z.array(z.string()),
  /** True if the response was saved after the workspace passed a plan limit. It is still saved and visible. */
  overLimit: z.boolean(),
});
export type ResponseMeta = z.infer<typeof responseMetaSchema>;

/** The response record (excluding revisions, notes, activity and resume tokens, which live alongside). */
export interface ResponseRecord {
  id: string;
  formId: string;
  formVersion: number;
  workspaceId: string;
  state: ResponseState;
  /** Docket workflow status. `null` until submitted. */
  status: string | null;
  assigneeId: string | null;
  revision: number;
  data: ResponseData;
  participants: Participant[];
  meta: ResponseMeta;
}
