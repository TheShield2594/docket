/**
 * Saving responses: submit, save-and-resume, and clean-up of abandoned saves.
 *
 * No account is needed for any of it. A "save and finish later" link carries a
 * random token; only its SHA-256 hash is stored, so the database alone can't be
 * used to open someone's half-filled form.
 *
 * Spam screening happens before these are called (it needs the visitor's IP),
 * in the route that receives the submission.
 */
import { createHash, randomBytes } from "node:crypto";
import { newId } from "@platform/core";
import type { Billing } from "@platform/billing";
import type { Database } from "@platform/db";
import { and, eq, gt, inArray, isNull, lte, notExists, notInArray, or, sql } from "drizzle-orm";
import type { AnswerError } from "../engine/check";
import type { FormState, PreparedForm } from "../engine/evaluate";
import { lockedAnswers, prefilledFields, withLocked } from "../engine/prefill";
import { processSubmission } from "../engine/submit";
import { evaluateForm } from "../engine/evaluate";
import { changedFields } from "../engine/redact";
import { isLocked } from "../schema/fields";
import type { FileRef, Participant, ResponseData, Row } from "../schema/response";
import { editTokens, files, formVersions, responseActivity, responseRevisions, responses, resumeTokens, type ResponseRow } from "./db/schema";
import { findPublishedForm, preparePublished } from "./forms";
import type { Outbox } from "./outbox";
import { withStandardPhones } from "./phone";
import { signedAnswers } from "./prefill";
import { summarise } from "./summary";
import { queueChange } from "./webhooks";

export type PublishedForm = NonNullable<Awaited<ReturnType<typeof findPublishedForm>>>;

/** Answers bigger than this (as JSON) are refused. Files don't count: they're uploaded separately. */
export const MAX_ANSWERS_BYTES = 512 * 1024;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DAY_MS = 86_400_000;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * A short reference people can quote when they get in touch, e.g. `7F3K-9Q2M`.
 * Taken from the end of the response ID, so the inbox can find a response by it.
 */
export function responseReference(id: string): string {
  const tail = id.slice(-8).toUpperCase();
  return `${tail.slice(0, 4)}-${tail.slice(4)}`;
}

/** What the browser says about where answers came from. */
interface Origins {
  /** The link's `p` parameter. Its signature is checked again here. */
  signed?: string | null | undefined;
  /** Prefilled questions the respondent left as they were. */
  prefilled?: unknown;
}

export interface SubmitInput extends Origins {
  answers: unknown;
  /** The save-and-resume token, when the response was started earlier and saved. */
  resumeToken?: string | null | undefined;
  /** Today in the form's time zone, `YYYY-MM-DD`. */
  today: string;
}

export type SubmitOutcome =
  | { ok: true; id: string; reference: string; state: FormState; overLimit: boolean; /** For changing it later, if the form lets people. */ edit: EditLink | null; /** A copy is on its way to the address they gave. */ emailed: boolean }
  | { ok: false; reason: "invalid"; errors: AnswerError[] }
  | { ok: false; reason: "too_large" }
  | { ok: false; reason: "stale_link" };

export interface SaveInput extends Origins {
  answers: unknown;
  lastPageId?: string | null | undefined;
  lastFieldId?: string | null | undefined;
  /** The token from an earlier save of this attempt, so it updates instead of starting again. */
  token?: string | null | undefined;
  today: string;
}

export type SaveOutcome = { ok: true; token: string; expiresAt: Date } | { ok: false; reason: "disabled" | "too_large" | "stale_link" };

export interface Resumed {
  responseId: string;
  answers: ResponseData;
  /** Which of them were prefilled. */
  prefilled: string[];
  lastPageId: string | null;
  lastFieldId: string | null;
  expiresAt: Date;
}

export interface EditLink {
  token: string;
  expiresAt: Date;
}

/** Why answers can't be changed any more. */
export type EditRefusal = "gone" | "form_closed" | "closed" | "decided" | "stage" | "redacted";

export type Editable =
  | { ok: true; /** The form as it was when they sent it. */ form: PublishedForm; answers: ResponseData; prefilled: string[]; revision: number; reference: string; expiresAt: Date }
  | { ok: false; reason: EditRefusal; reference: string | null };

export interface EditInput {
  answers: unknown;
  /** The revision they were looking at. */
  revision: number;
  today: string;
}

export type EditOutcome =
  | { ok: true; state: FormState; reference: string; revision: number; /** False if the answers are the same as before, when nothing is saved. */ changed: boolean }
  | { ok: false; reason: "invalid"; errors: AnswerError[] }
  | { ok: false; reason: EditRefusal | "too_large" | "stale" };

/** How long a link for changing answers works. The form's own rules usually end it before. */
export const EDIT_DAYS = 90;

/** Makes a link that lets whoever has it change this response, as part of a change to the response. */
export async function newEditLink(tx: Tx | Database, responseId: string, at: Date): Promise<EditLink> {
  const link = { token: randomBytes(32).toString("base64url"), expiresAt: new Date(at.getTime() + EDIT_DAYS * DAY_MS) };
  await tx.insert(editTokens).values({ tokenHash: hashToken(link.token), responseId, expiresAt: link.expiresAt, createdAt: at });
  return link;
}

export interface ResponseServiceOptions {
  db: Database;
  billing: Billing;
  /** Mail about responses. Left out when the platform sends none. */
  outbox?: Outbox | undefined;
  now?: () => Date;
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function createResponseService({ db, billing, outbox, now = () => new Date() }: ResponseServiceOptions) {
  const tooLarge = (answers: unknown) => JSON.stringify(answers ?? {}).length > MAX_ANSWERS_BYTES;

  /** The partial response a live token points to, for this form, locked for update. */
  async function partialFor(tx: Tx, formId: string, token: string | null | undefined, at: Date) {
    if (!token || !TOKEN_PATTERN.test(token)) return null;
    const [row] = await tx
      .select({ id: responses.id, startedAt: responses.startedAt, locked: resumeTokens.locked })
      .from(resumeTokens)
      .innerJoin(responses, eq(responses.id, resumeTokens.responseId))
      .where(and(eq(resumeTokens.tokenHash, hashToken(token)), gt(resumeTokens.expiresAt, at), eq(responses.formId, formId), eq(responses.state, "partial")))
      .for("update", { of: responses });
    return row ?? null;
  }

  /**
   * What locked questions say: from the link's signature, or from when these answers were saved.
   * Null if the link was signed with a key that's since been replaced. The respondent has been
   * looking at its answers, so they're told, rather than sent off without them.
   */
  async function lockedFor(form: PublishedForm, prepared: PreparedForm, signed: unknown, token: string | null | undefined, today: string, at: Date): Promise<Record<string, unknown> | null> {
    if (![...prepared.index.fields.values()].some(({ field }) => isLocked(field))) return {};
    const saved = (await db.transaction((tx) => partialFor(tx, form.id, token, at)))?.locked;
    const fromLink = await signedAnswers(db, form.id, signed);
    if (signed && !fromLink && !saved) return null;
    return { ...saved, ...lockedAnswers(prepared, fromLink, { today }) };
  }

  return {
    /**
     * Checks and saves a submission. The engine's answer is the one that counts:
     * hidden answers are dropped and calculated values are worked out here.
     * A plan limit never stops a response being saved; it's flagged instead.
     */
    async submit(form: PublishedForm, input: SubmitInput): Promise<SubmitOutcome> {
      if (tooLarge(input.answers)) return { ok: false, reason: "too_large" };
      const prepared = preparePublished(form.id, form.version, form.definition);
      const at = now();
      const locked = await lockedFor(form, prepared, input.signed, input.resumeToken, input.today, at);
      if (!locked) return { ok: false, reason: "stale_link" };
      const result = processSubmission(prepared, withLocked(prepared, input.answers, locked), { today: input.today });
      if (!result.ok) return { ok: false, reason: "invalid", errors: result.errors };

      const phones = withStandardPhones(prepared, result.data);
      if (phones.errors.length) return { ok: false, reason: "invalid", errors: phones.errors };

      const receipt = (await outbox?.wantsReceipt(form, phones.data)) ?? false;
      const status = form.definition.settings.docket.statuses[0]!;
      const saved = await db.transaction(async (tx) => {
        const partial = await partialFor(tx, form.id, input.resumeToken, at);
        const id = partial?.id ?? newId("rsp");
        const settled = await settleFiles(tx, form, prepared, phones.data, id, true);
        if (settled.errors.length) return { id: null, errors: settled.errors };

        const participant: Participant = { id: newId("prt"), role: "respondent", userId: null, email: null, fieldScope: null };
        const values = {
          formVersion: form.version,
          state: "submitted" as const,
          status,
          data: settled.data,
          prefilledFields: prefilledFields(prepared.definition, settled.data, input.prefilled),
          submittedAt: at,
          stageChangedAt: at,
          summary: summarise(form.definition, settled.data),
          lastSavedAt: at,
          updatedAt: at,
        };
        if (partial) {
          await tx.update(responses).set(values).where(eq(responses.id, id));
          await tx.delete(resumeTokens).where(eq(resumeTokens.responseId, id));
        } else {
          await tx.insert(responses).values({ id, workspaceId: form.workspaceId, formId: form.id, participants: [participant], startedAt: at, ...values });
        }
        await attachFiles(tx, id, settled.fileIds);
        const [row] = await tx.select().from(responses).where(eq(responses.id, id));
        await tx.insert(responseActivity).values({
          id: newId("act"),
          responseId: id,
          at,
          actorType: "respondent",
          actorId: row!.participants[0]?.id ?? null,
          type: "submitted",
          detail: { formVersion: form.version, status },
        });
        // Only noted down here. It's sent later, so a mail server that fails can't lose the response.
        await outbox?.submitted(tx, form, id, receipt);
        await queueChange(tx, "submitted", row!, "respondent", at);
        const edit = form.definition.settings.respondentEdit?.enabled ? await newEditLink(tx, id, at) : null;
        return { id, errors: [], edit };
      });
      if (!saved.id) return { ok: false, reason: "invalid", errors: saved.errors };

      // Counted after the response is safely stored. Over the limit: still saved, flagged, and noted for the owner.
      const usage = await billing.recordUsage(form.workspaceId, "docket", "responses");
      if (usage.overLimit) {
        await db.update(responses).set({ overLimit: true }).where(eq(responses.id, saved.id));
        await db.insert(responseActivity).values({ id: newId("act"), responseId: saved.id, actorType: "system", type: "over_limit", detail: { used: usage.used } });
        await outbox?.overLimit(form.workspaceId);
      }
      return { ok: true, id: saved.id, reference: responseReference(saved.id), state: result.state, overLimit: usage.overLimit, emailed: receipt, edit: saved.edit };
    },

    /**
     * "Save and finish later". Answers aren't checked (they're unfinished), but
     * hidden answers are dropped and uploads that aren't this form's are left
     * out. Each save extends the link's life to the form's `expiresDays`.
     */
    async saveProgress(form: PublishedForm, input: SaveInput): Promise<SaveOutcome> {
      const settings = form.definition.settings.saveAndResume;
      if (!settings.enabled) return { ok: false, reason: "disabled" };
      if (tooLarge(input.answers)) return { ok: false, reason: "too_large" };
      const prepared = preparePublished(form.id, form.version, form.definition);
      const at = now();
      const locked = await lockedFor(form, prepared, input.signed, input.token, input.today, at);
      if (!locked) return { ok: false, reason: "stale_link" };
      const data = evaluateForm(prepared, withLocked(prepared, input.answers, locked), { today: input.today }).data;
      const lastPageId = form.definition.pages.some((p) => p.id === input.lastPageId) ? input.lastPageId! : null;
      const lastFieldId = input.lastFieldId && prepared.index.fields.has(input.lastFieldId) ? input.lastFieldId : null;

      const expiresAt = new Date(at.getTime() + settings.expiresDays * DAY_MS);
      return db.transaction(async (tx) => {
        const partial = await partialFor(tx, form.id, input.token, at);
        const id = partial?.id ?? newId("rsp");
        if (!partial) {
          const participant: Participant = { id: newId("prt"), role: "respondent", userId: null, email: null, fieldScope: null };
          await tx.insert(responses).values({ id, workspaceId: form.workspaceId, formId: form.id, formVersion: form.version, state: "partial", participants: [participant], data: {}, startedAt: at });
        }
        const settled = await settleFiles(tx, form, prepared, data, id, false);
        await tx.update(responses).set({ formVersion: form.version, data: settled.data, prefilledFields: prefilledFields(prepared.definition, settled.data, input.prefilled), lastPageId, lastFieldId, lastSavedAt: at, updatedAt: at }).where(eq(responses.id, id));
        await attachFiles(tx, id, settled.fileIds);

        // One live link per attempt: saving again replaces it, so an old copy of the link stops working.
        const token = partial && input.token ? input.token : randomBytes(32).toString("base64url");
        await tx.delete(resumeTokens).where(eq(resumeTokens.responseId, id));
        await tx.insert(resumeTokens).values({ tokenHash: hashToken(token), responseId: id, expiresAt, locked, createdAt: at });
        return { ok: true as const, token, expiresAt };
      });
    },

    /** The saved answers behind a resume link, or null if it's wrong, expired, already submitted or for another form. */
    async resume(form: PublishedForm, token: string): Promise<Resumed | null> {
      if (!TOKEN_PATTERN.test(token)) return null;
      const [row] = await db
        .select({ id: responses.id, data: responses.data, prefilled: responses.prefilledFields, lastPageId: responses.lastPageId, lastFieldId: responses.lastFieldId, expiresAt: resumeTokens.expiresAt, locked: resumeTokens.locked })
        .from(resumeTokens)
        .innerJoin(responses, eq(responses.id, resumeTokens.responseId))
        .where(and(eq(resumeTokens.tokenHash, hashToken(token)), gt(resumeTokens.expiresAt, now()), eq(responses.formId, form.id), eq(responses.state, "partial")));
      if (!row) return null;
      const prepared = preparePublished(form.id, form.version, form.definition);
      const lastPageId = form.definition.pages.some((p) => p.id === row.lastPageId) ? row.lastPageId : null;
      const lastFieldId = row.lastFieldId && prepared.index.fields.has(row.lastFieldId) ? row.lastFieldId : null;
      const answers = withLocked(prepared, row.data, row.locked) as ResponseData;
      return { responseId: row.id, answers, prefilled: row.prefilled, lastPageId, lastFieldId, expiresAt: row.expiresAt };
    },

    /**
     * What an edit link opens: the answers, with the form as it was when they were sent, or
     * why they can't be changed. `latest` is the form as published now, whose settings say
     * whether they can.
     */
    async editable(latest: PublishedForm, token: string): Promise<Editable> {
      const found = await db.transaction((tx) => forEdit(tx, latest, token));
      if (!found.ok) return { ok: false, reason: found.reason, reference: found.row && responseReference(found.row.id) };
      const { row, form, expiresAt } = found;
      return { ok: true, form, answers: row.data, prefilled: row.prefilledFields, revision: row.revision, reference: responseReference(row.id), expiresAt };
    },

    /**
     * Saves changed answers as a new revision and keeps the old ones. They're checked just as
     * when a form is sent, against the version it was filled in on. The response is locked
     * throughout, so that an owner deciding at the same moment either comes first, and this is
     * refused, or decides on the new answers.
     */
    async saveEdit(latest: PublishedForm, token: string, input: EditInput): Promise<EditOutcome> {
      if (tooLarge(input.answers)) return { ok: false, reason: "too_large" };
      const at = now();
      return db.transaction(async (tx): Promise<EditOutcome> => {
        const found = await forEdit(tx, latest, token);
        if (!found.ok) return { ok: false, reason: found.reason };
        const { row, form } = found;
        if (row.revision !== input.revision) return { ok: false, reason: "stale" };
        const prepared = preparePublished(form.id, form.version, form.definition);
        const result = processSubmission(prepared, withFixed(prepared, input.answers, row.data), { today: input.today });
        if (!result.ok) return { ok: false, reason: "invalid", errors: result.errors };
        const phones = withStandardPhones(prepared, result.data);
        if (phones.errors.length) return { ok: false, reason: "invalid", errors: phones.errors };
        const settled = await settleFiles(tx, form, prepared, phones.data, row.id, true);
        if (settled.errors.length) return { ok: false, reason: "invalid", errors: settled.errors };

        const fieldIds = changedFields(prepared, row.data, settled.data);
        const reference = responseReference(row.id);
        if (!fieldIds.length) return { ok: true, state: result.state, reference, revision: row.revision, changed: false };
        const revision = row.revision + 1;
        const by = row.participants[0]?.id ?? null;
        await tx.insert(responseRevisions).values({ responseId: row.id, revision: row.revision, data: row.data, editedBy: by, editedAt: at });
        const changed = new Set(fieldIds);
        const [saved] = await tx
          .update(responses)
          .set({ data: settled.data, summary: summarise(form.definition, settled.data), revision, prefilledFields: row.prefilledFields.filter((id) => !changed.has(id)), lastSavedAt: at, updatedAt: at })
          .where(eq(responses.id, row.id))
          .returning();
        await attachFiles(tx, row.id, settled.fileIds);
        await tx.insert(responseActivity).values({ id: newId("act"), responseId: row.id, at, actorType: "respondent", actorId: by, type: "respondent_edited", detail: { revision, fieldIds } });
        await queueChange(tx, "respondent_edited", saved!, "respondent", at);
        return { ok: true, state: result.state, reference, revision, changed: true };
      });
    },

    /**
     * Removes expired resume links and the unfinished responses left with no
     * link. Their uploads are detached, so the upload clean-up deletes them.
     */
    removeAbandoned: () => removeAbandoned(db, now()),
  };

  /** The response an edit link is for, locked, with the version of the form it was filled in on. */
  async function forEdit(tx: Tx, latest: PublishedForm, token: string): Promise<{ ok: true; row: ResponseRow; form: PublishedForm; expiresAt: Date } | { ok: false; reason: EditRefusal; row: ResponseRow | null }> {
    if (!TOKEN_PATTERN.test(token)) return { ok: false, reason: "gone", row: null };
    const [found] = await tx
      .select({ row: responses, expiresAt: editTokens.expiresAt, definition: formVersions.definition })
      .from(editTokens)
      .innerJoin(responses, eq(responses.id, editTokens.responseId))
      .innerJoin(formVersions, and(eq(formVersions.formId, responses.formId), eq(formVersions.version, responses.formVersion)))
      .where(and(eq(editTokens.tokenHash, hashToken(token)), gt(editTokens.expiresAt, now()), eq(responses.formId, latest.id), eq(responses.state, "submitted")))
      .for("update", { of: responses });
    if (!found) return { ok: false, reason: "gone", row: null };
    const { row, expiresAt, definition } = found;
    const reason = editRefusal(latest, row, definition.settings.docket.statuses);
    return reason ? { ok: false, reason, row } : { ok: true, row, expiresAt, form: { ...latest, version: row.formVersion, definition } };
  }

  /**
   * Checks every file answer against the uploads table: it must be this form's,
   * for this question, and not attached to another response. Names, sizes and
   * types are taken from the upload record, not from the browser. With `strict`
   * a bad reference is an error; otherwise it's quietly left out.
   */
  async function settleFiles(tx: Tx, form: PublishedForm, prepared: PreparedForm, data: ResponseData, responseId: string, strict: boolean) {
    const out: ResponseData = structuredClone(data);
    const slots: { fieldId: string; pageId: string; key: string; rowId?: string; rowIndex?: number; holder: Record<string, unknown> }[] = [];
    for (const [id, entry] of prepared.index.fields) {
      if (entry.field.type !== "file") continue;
      if (!entry.group) {
        if (out[id] !== undefined) slots.push({ fieldId: id, pageId: entry.page.id, key: id, holder: out });
        continue;
      }
      const rows = (out[entry.group.id] ?? []) as Row[];
      rows.forEach((row, rowIndex) => {
        if (row[id] !== undefined) slots.push({ fieldId: id, pageId: entry.page.id, key: `${entry.group!.id}[${rowIndex}].${id}`, rowId: row._rowId, rowIndex, holder: row });
      });
    }

    const wanted = slots.flatMap((s) => (s.holder[s.fieldId] as FileRef[]).map((r) => r.fileId));
    const known = wanted.length
      ? await tx
          .select()
          .from(files)
          .where(and(inArray(files.id, wanted), eq(files.formId, form.id), or(isNull(files.responseId), eq(files.responseId, responseId))))
      : [];
    const byId = new Map(known.map((f) => [f.id, f]));

    const errors: AnswerError[] = [];
    const fileIds: string[] = [];
    for (const s of slots) {
      const kept: FileRef[] = [];
      for (const ref of s.holder[s.fieldId] as FileRef[]) {
        const row = byId.get(ref.fileId);
        if (row && row.fieldId === s.fieldId && !fileIds.includes(row.id)) {
          kept.push({ fileId: row.id, name: row.name, size: row.size, mimeType: row.mimeType });
          fileIds.push(row.id);
        } else if (strict) {
          errors.push({
            fieldId: s.fieldId,
            pageId: s.pageId,
            key: s.key,
            ...(s.rowId !== undefined ? { rowId: s.rowId, rowIndex: s.rowIndex! } : {}),
            code: "file_unavailable",
            message: `"${ref.name}" is no longer available. Remove it and upload it again.`,
          });
        }
      }
      if (kept.length) s.holder[s.fieldId] = kept;
      else delete s.holder[s.fieldId];
    }
    return { data: out, errors, fileIds };
  }

  /** Attaches the given uploads to the response and detaches any it no longer uses (they're then cleaned up). */
  async function attachFiles(tx: Tx, responseId: string, fileIds: string[]) {
    await tx
      .update(files)
      .set({ responseId: null })
      .where(fileIds.length ? and(eq(files.responseId, responseId), notInArray(files.id, fileIds)) : eq(files.responseId, responseId));
    if (fileIds.length) await tx.update(files).set({ responseId }).where(inArray(files.id, fileIds));
  }
}

export type ResponseService = ReturnType<typeof createResponseService>;

/** How many rows go in one transaction, so that clearing up never holds many for long. */
export const DELETE_BATCH = 1000;

/** Expired "finish later" links, then unfinished responses that no link opens. A batch at a time, so that nobody saving waits long. */
export async function removeAbandoned(db: Database, at: Date, batch = DELETE_BATCH): Promise<{ tokens: number; responses: number }> {
  const out = { tokens: 0, responses: 0 };
  for (let count = batch; count === batch; out.tokens += count) {
    const old = db.select({ hash: resumeTokens.tokenHash }).from(resumeTokens).where(lte(resumeTokens.expiresAt, at)).limit(batch);
    count = (await db.delete(resumeTokens).where(inArray(resumeTokens.tokenHash, old)).returning({ hash: resumeTokens.tokenHash })).length;
  }
  for (let count = batch; count === batch; ) {
    const old = db.select({ hash: editTokens.tokenHash }).from(editTokens).where(lte(editTokens.expiresAt, at)).limit(batch);
    count = (await db.delete(editTokens).where(inArray(editTokens.tokenHash, old)).returning({ hash: editTokens.tokenHash })).length;
  }
  for (let count = batch; count === batch; out.responses += count) {
    count = await db.transaction(async (tx) => {
      const orphaned = and(
        eq(responses.state, "partial"),
        notExists(tx.select({ one: sql`1` }).from(resumeTokens).where(eq(resumeTokens.responseId, responses.id))),
      );
      const ids = (await tx.select({ id: responses.id }).from(responses).where(orphaned).limit(batch).for("update")).map((r) => r.id);
      if (ids.length) {
        await tx.update(files).set({ responseId: null }).where(inArray(files.responseId, ids));
        await tx.delete(responses).where(inArray(responses.id, ids));
      }
      return ids.length;
    });
  }
  return out;
}

/** Whether the form's settings, or what the team has done, rule out changing a response. */
function editRefusal(latest: PublishedForm, row: ResponseRow, older: readonly string[]): EditRefusal | null {
  const { respondentEdit: rule, docket } = latest.definition.settings;
  if (!rule?.enabled) return "gone";
  if (latest.closed) return "form_closed";
  if (row.closedAt) return "closed";
  if (row.outcome) return "decided";
  // Someone asked for these to be gone, so they aren't to be filled in again.
  if (row.redactedFields.length) return "redacted";
  if (rule.untilStatus) {
    // A stage that has since been taken out is where it was in the version they filled in.
    const stages = docket.statuses.includes(row.status!) ? docket.statuses : older;
    const [is, until] = [stages.indexOf(row.status!), stages.indexOf(rule.untilStatus)];
    if (is < 0 || until < 0 ? row.status !== docket.statuses[0] : is >= until) return "stage";
  }
  return null;
}

/** The answers, with those the respondent can't see or change as they were: hidden questions, and ones a signed link fixed. */
function withFixed(prepared: PreparedForm, answers: unknown, before: ResponseData): Record<string, unknown> {
  const out = withLocked(prepared, answers, before);
  for (const { field, group } of prepared.index.fields.values()) {
    if (group || field.type !== "hidden") continue;
    delete out[field.id];
    if (before[field.id] !== undefined) out[field.id] = before[field.id];
  }
  return out;
}
