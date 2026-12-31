import { z } from "zod";

/** A reference to an uploaded file on platform storage. */
export const fileRefSchema = z.strictObject({
  fileId: z.string().min(1).max(200),
  name: z.string().min(1).max(500),
  size: z.int().min(0),
  mimeType: z.string().min(1).max(200),
});
export type FileRef = z.infer<typeof fileRefSchema>;

/** The parts of an address, in the order they're written. */
export const ADDRESS_PARTS = ["line1", "line2", "city", "region", "postcode", "country"] as const;
export type AddressPart = (typeof ADDRESS_PARTS)[number];
/** Parts left blank are absent. */
export type Address = { [K in AddressPart]?: string };
export const MAX_ADDRESS_PART = 200;

/** The space a signature is drawn in, in the drawing's own units. */
export const SIGNATURE_SIZE = { width: 600, height: 200 } as const;
export const MAX_DRAWING = 20_000;
/** An SVG path of straight lines between whole numbers, and nothing else SVG can do. */
const DRAWING = /^(?:[ML]\d{1,3} \d{1,3})+$/;
export interface Signature {
  name: string;
  drawing?: string;
}

/** A scalar or list answer to a non-group field. */
export type LeafValue = string | number | boolean | string[] | FileRef[] | Address | Signature;

const plain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const words = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** An address as it's stored: known parts only, trimmed. Null if every part is blank. */
export function readAddress(value: unknown): Address | null {
  if (!plain(value)) return null;
  const parts = ADDRESS_PARTS.flatMap((p) => (words(value[p]) ? [[p, words(value[p])] as const] : []));
  return parts.length ? Object.fromEntries(parts) : null;
}

/** A signature as it's stored. Null if there's neither a name nor a drawing; the name is "" if only that is missing. */
export function readSignature(value: unknown): Signature | null {
  if (!plain(value)) return null;
  const drawing = typeof value.drawing === "string" && value.drawing.length <= MAX_DRAWING && DRAWING.test(value.drawing) ? value.drawing : undefined;
  const name = words(value.name);
  return name || drawing ? { name, ...(drawing ? { drawing } : {}) } : null;
}

/** A ranking without options the form no longer has, or anything twice. */
export function readRanking(value: unknown, options: readonly { value: string }[]): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value)].filter((v): v is string => options.some((o) => o.value === v));
}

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
  /** "respondent", or on a form that several people fill in, the ID that person has there. */
  role: z.string().min(1).max(64),
  userId: z.string().nullable(),
  email: z.string().nullable(),
  /** The questions this participant fills in. `null` means all. */
  fieldScope: z.array(z.string()).nullable(),
  /** When a link was last made for them, when they first saved something, and when they sent their part. Not kept when there's only one. */
  invitedAt: z.iso.datetime().nullable().optional(),
  startedAt: z.iso.datetime().nullable().optional(),
  submittedAt: z.iso.datetime().nullable().optional(),
});
export type Participant = z.infer<typeof participantSchema>;

export const responseMetaSchema = z.strictObject({
  startedAt: z.iso.datetime(),
  submittedAt: z.iso.datetime().nullable(),
  lastSavedAt: z.iso.datetime(),
  lastPageId: z.string().nullable(),
  prefilledFields: z.array(z.string()),
  /** Questions whose answers were taken out for good, e.g. for a privacy request. */
  redactedFields: z.array(z.string()).default([]),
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
  /** Workflow stage while open (one of `settings.docket.statuses`). `null` until submitted. */
  status: string | null;
  /** The decision (one of `settings.docket.outcomes`), or `null` while undecided. */
  outcome: string | null;
  /** Why the outcome was chosen. Required for outcomes in `settings.docket.reasonRequiredFor`. */
  outcomeReason: string | null;
  /** When the response was closed. Closing keeps `status` and `outcome` as they were. */
  closedAt: string | null;
  assigneeId: string | null;
  revision: number;
  data: ResponseData;
  participants: Participant[];
  meta: ResponseMeta;
}
