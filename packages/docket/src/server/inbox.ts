/**
 * The Docket inbox: finding responses and working on them. Every change
 * (stage, decision, assignee, closing, notes) is written to the append-only
 * activity log with who made it, in the same transaction as the change.
 * Viewers can read; editors work on responses; admins can delete them.
 */
import type { Auth, Member, Role, Session } from "@platform/auth";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { evaluateForm, type PreparedForm } from "../engine/evaluate";
import { peopleOf } from "../engine/people";
import { heldFields, redactionReach, withoutAnswers } from "../engine/redact";
import { todayIn } from "../logic/dates";
import type { DocketSettings, FormDefinition } from "../schema/form";
import type { ResponseData } from "../schema/response";
import { indexForm } from "../schema/structure";
import { decisionProblem } from "../schema/workflow";
import { files, formVersions, forms, participantLinks, responseActivity, responseNotes, responseRevisions, responses, retentionLog, type ActivityRow, type FileRow, type NoteRow, type ResponseRevisionRow, type ResponseRow } from "./db/schema";
import { preparePublished } from "./forms";
import { answerColumns, exportFilename, toCsv, type ExportFormat } from "./export";
import { toResponseRecord } from "./records";
import { summarise } from "./summary";
import { queueChange, queueDeleted, redactDeliveries, withoutEmails } from "./webhooks";
import { DELETE_BATCH, newPartLink, nextUp, responseReference, type NextPart } from "./responses";

export type InboxErrorCode = "not_found" | "invalid" | "conflict";

export class InboxError extends Error {
  override name = "InboxError";
  constructor(
    readonly code: InboxErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** The uploads in some answers. */
const fileIdsIn = (data: unknown): string[] =>
  Array.isArray(data) ? data.flatMap(fileIdsIn) : typeof data === "object" && data !== null ? ("fileId" in data ? [String(data.fileId)] : Object.values(data).flatMap(fileIdsIn)) : [];

/** Groups that aren't stages. A stage group holds responses at that stage with no decision, not closed. */
export const INBOX_GROUPS = ["open", "decided", "closed", "all"] as const;

export interface InboxQuery {
  formId?: string | undefined;
  /** "open" (default), "decided", "closed", "all", or a stage ID. */
  group?: string | undefined;
  /** Leaves out those with a decision. */
  undecided?: boolean | undefined;
  /** "me", "none", or a user ID. */
  assignee?: string | undefined;
  /** A reference such as `7F3K-9Q2M`, or words in the answers. */
  q?: string | undefined;
  /** Only those that have waited past their stage's target. */
  late?: boolean | undefined;
  sort?: InboxSort | undefined;
  dir?: "asc" | "desc" | undefined;
  page?: number | undefined;
}

export const INBOX_SORTS = ["submitted", "waiting", "respondent"] as const;
export type InboxSort = (typeof INBOX_SORTS)[number];
/** The way each goes unless asked otherwise: the newest, the longest wait, and A to Z. */
export const defaultDir = (sort: InboxSort): "asc" | "desc" => (sort === "respondent" ? "asc" : "desc");

export interface InboxRow {
  id: string;
  reference: string;
  formId: string;
  formTitle: string;
  status: string;
  /** The form's first stage: responses there haven't been looked at yet. */
  firstStage: string | null;
  outcome: string | null;
  closed: boolean;
  assigneeId: string | null;
  assigneeName: string | null;
  submittedAt: Date;
  overLimit: boolean;
  /** The first short answers (usually the respondent's name), to tell rows apart. */
  summary: string;
  /** Since when it has been at its stage. Null once it's decided or closed. */
  waitingSince: Date | null;
  /** How many days the form allows for that stage, if it says. */
  targetDays: number | null;
}

export interface InboxPage {
  rows: InboxRow[];
  total: number;
  page: number;
  pageSize: number;
  /** Count per group, with the search and assignee filters applied. */
  counts: Record<string, number>;
  /** The chosen form's stages in order, or every stage across the workspace's forms. */
  stages: string[];
  /** Open ones past their stage's target, whatever the group. */
  late: number;
  /** Open ones with nobody assigned, when looking at your own. */
  unassigned?: number | undefined;
  /** Any of the forms shown has targets. */
  hasTargets: boolean;
  /** Responses saved after a plan limit was reached. Shown so the owner knows. */
  overLimit: number;
}

export interface ResponseDetail {
  response: ResponseRow;
  reference: string;
  /** `definition` is the version the response was filled against; `workflow` is the form's current one. */
  form: { id: string; title: string; slug: string; definition: FormDefinition; workflow: DocketSettings };
  activity: (ActivityRow & { actorName: string | null })[];
  notes: (NoteRow & { authorName: string })[];
  files: FileRow[];
  members: Member[];
  /** For a form that several people fill in: how far each has got, in order. */
  people: PersonProgress[];
}

export interface PersonProgress {
  id: string;
  label: string;
  email: string | null;
  state: "waiting" | "invited" | "started" | "submitted";
  /** When it got to that. */
  since: string | null;
  /** When their link stops working. */
  expiresAt: Date | null;
  /** It's their turn. */
  next: boolean;
}

export const INBOX_PAGE_SIZE = 50;
export const MAX_NOTE_LENGTH = 10_000;
export const MAX_REASON_LENGTH = 2_000;

export interface RedactionChoice {
  /** Question IDs, or every answer. */
  fields: string[] | "all";
  /** Also blank the internal notes. */
  notes?: boolean | undefined;
}

export interface RedactionPlan {
  /** What will go, in the form's order. `because` marks a calculated value that goes as it was worked out from another. */
  fields: { id: string; label: string; group: string | null; because: boolean }[];
  /** Questions inside those groups that have answers, which can go on their own. */
  inGroups: { id: string; label: string; groupId: string }[];
  files: { id: string; name: string }[];
  /** How many notes will be blanked. */
  notes: number;
}

/** What a redacted note says instead. */
export const REDACTED_NOTE = "[redacted]";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Change = { type: string; detail: Record<string, unknown>; set: Partial<ResponseRow> };

export interface ManyResult {
  changed: string[];
  failed: { id: string; reference: string; message: string }[];
}

export function createInboxService({ db, auth }: { db: Database; auth: Auth }) {
  const allow = (session: Session | null, role: Role): Session => {
    auth.requireWorkspaceRole(session, session?.workspaceId ?? "", role);
    return session!;
  };

  const namer = (s: Session) => {
    const members = new Map(auth.listWorkspaceMembers(s.workspaceId).map((m) => [m.user.id, m.user.name]));
    return (id: string | null) => (id ? (members.get(id) ?? auth.nameOf(s.workspaceId, id) ?? "Former member") : null);
  };

  const notFound = () => new InboxError("not_found", "That response doesn't exist, or it's in another workspace.");
  const mine = (s: Session, id: string) => and(eq(responses.id, id), eq(responses.workspaceId, s.workspaceId), eq(responses.state, "submitted"));

  /** Each form's latest published definition. Its workflow settings are the ones the inbox uses. */
  async function latestDefinitions(formIds: string[]): Promise<Map<string, FormDefinition>> {
    if (!formIds.length) return new Map();
    const rows = await db
      .select({ id: forms.id, definition: formVersions.definition })
      .from(forms)
      .innerJoin(formVersions, and(eq(formVersions.formId, forms.id), eq(formVersions.version, forms.publishedVersion)))
      .where(inArray(forms.id, formIds));
    return new Map(rows.map((r) => [r.id, r.definition]));
  }

  async function workflowOf(formId: string): Promise<DocketSettings> {
    const def = (await latestDefinitions([formId])).get(formId);
    /* v8 ignore next -- a submitted response's form always has a published version */
    if (!def) throw notFound();
    return def.settings.docket;
  }

  /**
   * Locks the response, lets `decide` check it and say what changes, then
   * applies the change and logs it. Two people acting at once can't both win.
   */
  async function change(s: Session, id: string, decide: (row: ResponseRow, workflow: DocketSettings) => Change) {
    return db.transaction(async (tx) => {
      const [row] = await tx.select().from(responses).where(mine(s, id)).for("update");
      if (!row) throw notFound();
      const { type, detail, set } = decide(row, await workflowOf(row.formId));
      const at = new Date();
      const [updated] = await tx
        .update(responses)
        .set({ ...set, updatedAt: at })
        .where(eq(responses.id, id))
        .returning();
      await tx.insert(responseActivity).values({ id: newId("act"), responseId: id, at, actorType: "user", actorId: s.user.id, type, detail });
      await queueChange(tx, type, updated!, s.user.id, at);
      return updated!;
    });
  }

  /** What redacting this would take out, from the answers, their earlier revisions, the files and the notes. */
  async function planFor(tx: Tx | Database, row: ResponseRow, choice: RedactionChoice) {
    const [version] = await tx.select({ definition: formVersions.definition }).from(formVersions).where(and(eq(formVersions.formId, row.formId), eq(formVersions.version, row.formVersion)));
    const prepared = preparePublished(row.formId, row.formVersion, version!.definition);
    const revisions = await tx.select().from(responseRevisions).where(eq(responseRevisions.responseId, row.id));
    const attached = await tx.select({ id: files.id, name: files.name, fieldId: files.fieldId }).from(files).where(eq(files.responseId, row.id)).orderBy(asc(files.createdAt), asc(files.id));
    const written = choice.notes ? await tx.select({ id: responseNotes.id, body: responseNotes.body }).from(responseNotes).where(eq(responseNotes.responseId, row.id)) : [];

    const { index } = prepared;
    const held = heldFields(prepared, [row.data, ...revisions.map((r) => r.data)]);
    const all = choice.fields === "all";
    const asked = new Set(choice.fields === "all" ? held : choice.fields);
    for (const id of asked) if (!index.fields.has(id)) throw new InboxError("invalid", `There's no question with the ID "${id}" on this form.`);
    const reach = redactionReach(prepared, [...asked]);
    // A group that goes as a whole takes its questions with it, so only it is named.
    const going = held.filter((id) => reach.has(id) && !(index.fields.get(id)!.group && reach.has(index.fields.get(id)!.group!.id)));
    const state = evaluateForm(prepared, row.data, { today: todayIn(version!.definition.settings.timezone ?? "UTC", row.submittedAt!), redacted: row.redactedFields });
    const plan: RedactionPlan = {
      fields: going.map((id) => {
        const { field, group } = index.fields.get(id)!;
        return { id, label: labelOf(prepared, state, id), group: group ? labelOf(prepared, state, group.id) : null, because: field.type === "calculated" && !asked.has(id) };
      }),
      inGroups: held.flatMap((id) => {
        const { group } = index.fields.get(id)!;
        return group && going.includes(group.id) ? [{ id, label: labelOf(prepared, state, id), groupId: group.id }] : [];
      }),
      files: attached.filter((f) => all || reach.has(f.fieldId)).map(({ id, name }) => ({ id, name })),
      notes: written.filter((n) => n.body !== REDACTED_NOTE).length,
    };
    return { plan, prepared, revisions, reach, all };
  }

  /** The inbox's filters as SQL: `scope` without the group, `where` with it. */
  function filterFor(s: Session, query: InboxQuery) {
    const scope: SQL[] = [eq(responses.workspaceId, s.workspaceId), eq(responses.state, "submitted")];
    if (query.formId) scope.push(eq(responses.formId, query.formId));
    if (query.assignee === "me") scope.push(eq(responses.assigneeId, s.user.id));
    else if (query.assignee === "none") scope.push(isNull(responses.assigneeId));
    else if (query.assignee) scope.push(eq(responses.assigneeId, query.assignee));
    if (query.undecided) scope.push(isNull(responses.outcome));
    if (query.late) scope.push(isLate);
    const q = query.q?.trim().slice(0, 200);
    if (q) {
      const ref = q.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      const words = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const byRef = ref.length === 8 ? sql`upper(right(${responses.id}, 8)) = ${ref}` : sql`false`;
      scope.push(or(byRef, ilike(sql`${responses.data}::text`, words))!);
    }

    const group = query.group ?? "open";
    const groupWhere: SQL | undefined =
      group === "all"
        ? undefined
        : group === "open"
          ? isNull(responses.closedAt)
          : group === "closed"
            ? isNotNull(responses.closedAt)
            : group === "decided"
              ? and(isNotNull(responses.outcome), isNull(responses.closedAt))
              : and(eq(responses.status, group), isNull(responses.outcome), isNull(responses.closedAt));
    return { scope, where: and(...scope, groupWhere) };
  }

  /** Past its stage's target, by the form as it's published now. */
  const isLate: SQL = sql`${responses.closedAt} IS NULL AND ${responses.outcome} IS NULL AND ${responses.stageChangedAt} <= now() - interval '1 day' * (1 + (
    SELECT (v.definition -> 'settings' -> 'docket' -> 'targetDays' ->> ${responses.status})::int
    FROM ${forms} f JOIN ${formVersions} v ON v.form_id = f.id AND v.version = f.published_version
    WHERE f.id = ${responses.formId}))`;

  /** In the order asked for. Those waiting for nothing come last, and ties go newest first, so that pages don't overlap. */
  function orderOf({ sort = "submitted", dir = defaultDir(sort) }: InboxQuery): SQL[] {
    const way = (x: SQL, up: boolean) => (up ? sql`${x} ASC NULLS LAST` : sql`${x} DESC NULLS LAST`);
    const ties = [desc(responses.submittedAt), desc(responses.id)];
    if (sort === "waiting") return [way(sql`CASE WHEN ${responses.closedAt} IS NULL AND ${responses.outcome} IS NULL THEN ${responses.stageChangedAt} END`, dir === "desc"), ...ties];
    if (sort === "respondent") return [way(sql`nullif(lower(${responses.summary}), '')`, dir === "asc"), ...ties];
    return dir === "asc" ? [asc(responses.submittedAt), asc(responses.id)] : ties;
  }

  const mustBeOpen = (row: ResponseRow, doing: string) => {
    if (row.closedAt) throw new InboxError("conflict", `Reopen the response before ${doing}.`);
  };

  // What each change checks and does. The same whether it's made to one response or to many.
  const moving = (status: string) => (row: ResponseRow, workflow: DocketSettings): Change => {
    mustBeOpen(row, "changing its stage");
    if (!workflow.statuses.includes(status)) throw new InboxError("invalid", `"${status}" isn't one of this form's stages.`);
    if (row.status === status) throw new InboxError("conflict", `It's already at "${status}".`);
    return { type: "status_changed", detail: { from: row.status, to: status }, set: { status, stageChangedAt: new Date() } };
  };
  const assigning = (userId: string | null) => (row: ResponseRow): Change => {
    if (row.assigneeId === userId) throw new InboxError("conflict", userId ? "It's already assigned to them." : "It isn't assigned to anyone.");
    return { type: "assigned", detail: { from: row.assigneeId, to: userId }, set: { assigneeId: userId } };
  };
  const closing = (row: ResponseRow): Change => {
    if (row.closedAt) throw new InboxError("conflict", "It's already closed.");
    return { type: "closed", detail: {}, set: { closedAt: new Date() } };
  };
  const reopening = (row: ResponseRow): Change => {
    if (!row.closedAt) throw new InboxError("conflict", "It isn't closed.");
    return { type: "reopened", detail: {}, set: { closedAt: null } };
  };

  const mustBeMember = (s: Session, userId: string | null) => {
    if (userId && !auth.listWorkspaceMembers(s.workspaceId).some((m) => m.user.id === userId)) throw new InboxError("invalid", "That person isn't in this workspace.");
  };

  /** Makes a change to several responses, each in a transaction of its own, and says which it couldn't be made to and why. */
  async function many(session: Session | null, ids: string[], run: (s: Session, id: string) => Promise<unknown>, first?: (s: Session) => void): Promise<ManyResult> {
    const s = allow(session, "editor");
    first?.(s);
    const out: ManyResult = { changed: [], failed: [] };
    for (const id of [...new Set(ids)].slice(0, 200)) {
      try {
        await run(s, id);
        out.changed.push(id);
      } catch (e) {
        if (!(e instanceof InboxError)) throw e;
        out.failed.push({ id, reference: responseReference(id), message: e.message });
      }
    }
    return out;
  }

  return {
    async list(session: Session | null, query: InboxQuery = {}): Promise<InboxPage> {
      const s = allow(session, "viewer");
      const page = Math.max(1, Math.floor(Number.isFinite(query.page) ? query.page! : 1));

      const { scope, where } = filterFor(s, query);

      const decided = sql<boolean>`${responses.outcome} IS NOT NULL`;
      const closed = sql<boolean>`${responses.closedAt} IS NOT NULL`;
      const [rows, totals, byGroup, lateOnes, nobodys] = await Promise.all([
        db
          .select({ r: responses, formTitle: sql<string>`${forms.draft} ->> 'title'` })
          .from(responses)
          .innerJoin(forms, eq(forms.id, responses.formId))
          .where(where)
          .orderBy(...orderOf(query))
          .limit(INBOX_PAGE_SIZE)
          .offset((page - 1) * INBOX_PAGE_SIZE),
        db.select({ n: count() }).from(responses).where(where),
        db
          .select({ status: responses.status, decided, closed, overLimit: responses.overLimit, n: count() })
          .from(responses)
          .where(and(...scope))
          .groupBy(responses.status, decided, closed, responses.overLimit),
        db.select({ n: count() }).from(responses).where(and(...scope, isLate)),
        query.assignee === "me" ? db.select({ n: count() }).from(responses).where(filterFor(s, { formId: query.formId, assignee: "none" }).where) : null,
      ]);

      const counts: Record<string, number> = { open: 0, decided: 0, closed: 0, all: 0 };
      let overLimit = 0;
      const bump = (k: string, n: number) => (counts[k] = (counts[k] ?? 0) + n);
      for (const g of byGroup) {
        bump("all", g.n);
        if (g.overLimit) overLimit += g.n;
        if (g.closed) bump("closed", g.n);
        else {
          bump("open", g.n);
          bump(g.decided ? "decided" : g.status!, g.n);
        }
      }

      let defs: Map<string, FormDefinition>;
      let stages: string[];
      if (query.formId) {
        defs = await latestDefinitions([query.formId]);
        stages = [...(defs.get(query.formId)?.settings.docket.statuses ?? [])];
      } else {
        const all = await db.select({ id: forms.id }).from(forms).where(and(eq(forms.workspaceId, s.workspaceId), isNotNull(forms.publishedVersion)));
        defs = await latestDefinitions(all.map((f) => f.id));
        stages = [...new Set([...defs.values()].flatMap((d) => d.settings.docket.statuses))];
      }
      // Stages responses still hold after the form's stages were changed.
      for (const k of Object.keys(counts)) if (!(INBOX_GROUPS as readonly string[]).includes(k) && !stages.includes(k)) stages.push(k);
      for (const st of stages) counts[st] ??= 0;

      const name = namer(s);
      return {
        rows: rows.map(({ r, formTitle }) => ({
          id: r.id,
          reference: responseReference(r.id),
          formId: r.formId,
          formTitle,
          status: r.status!,
          firstStage: defs.get(r.formId)?.settings.docket.statuses[0] ?? null,
          outcome: r.outcome,
          closed: r.closedAt !== null,
          assigneeId: r.assigneeId,
          assigneeName: name(r.assigneeId),
          submittedAt: r.submittedAt!,
          overLimit: r.overLimit,
          summary: r.summary ?? summarise(defs.get(r.formId), r.data),
          waitingSince: r.closedAt || r.outcome ? null : r.stageChangedAt,
          targetDays: r.closedAt || r.outcome ? null : (defs.get(r.formId)?.settings.docket.targetDays?.[r.status!] ?? null),
        })),
        total: totals[0]!.n,
        page,
        pageSize: INBOX_PAGE_SIZE,
        counts,
        stages,
        late: lateOnes[0]!.n,
        unassigned: nobodys?.[0]!.n,
        hasTargets: [...defs.values()].some((d) => Object.keys(d.settings.docket.targetDays ?? {}).length > 0),
        overLimit,
      };
    },

    async get(session: Session | null, id: string): Promise<ResponseDetail> {
      const s = allow(session, "viewer");
      const [row] = await db.select().from(responses).where(mine(s, id));
      if (!row) throw notFound();
      const [[form], activity, notes, attached, workflow, links] = await Promise.all([
        db
          .select({ id: forms.id, slug: forms.slug, title: sql<string>`${forms.draft} ->> 'title'`, definition: formVersions.definition })
          .from(forms)
          .innerJoin(formVersions, and(eq(formVersions.formId, forms.id), eq(formVersions.version, row.formVersion)))
          .where(eq(forms.id, row.formId)),
        db.select().from(responseActivity).where(eq(responseActivity.responseId, id)).orderBy(asc(responseActivity.at), asc(responseActivity.id)),
        db.select().from(responseNotes).where(eq(responseNotes.responseId, id)).orderBy(asc(responseNotes.createdAt), asc(responseNotes.id)),
        db.select().from(files).where(eq(files.responseId, id)).orderBy(asc(files.createdAt), asc(files.id)),
        workflowOf(row.formId),
        db.select().from(participantLinks).where(eq(participantLinks.responseId, id)),
      ]);
      const name = namer(s);
      // What someone has only saved isn't sent yet.
      const unsent = new Set(links.flatMap((l) => fileIdsIn(l.draft)));
      const turn = nextUp(row.participants);
      const people = peopleOf(form!.definition);
      return {
        response: row,
        reference: responseReference(row.id),
        form: { ...form!, workflow },
        activity: activity.map((a) => ({ ...a, actorName: a.actorType === "user" ? name(a.actorId) : null })),
        notes: notes.map((n) => ({ ...n, authorName: name(n.authorId)! })),
        files: attached.filter((f) => !unsent.has(f.id)),
        people: people.length && row.participants.length === people.length
          ? row.participants.map((p) => ({
              id: p.id,
              label: people.find((x) => x.id === p.role)?.label ?? p.role,
              email: p.email,
              state: p.submittedAt ? "submitted" : p.startedAt ? "started" : p.invitedAt ? "invited" : "waiting",
              since: p.submittedAt ?? p.startedAt ?? p.invitedAt ?? null,
              expiresAt: (!p.submittedAt && links.find((l) => l.participantId === p.id)?.expiresAt) || null,
              next: p === turn,
            }))
          : [],
        members: auth.listWorkspaceMembers(s.workspaceId),
      };
    },

    /** What it said before the respondent changed it, the latest first. */
    async revisions(session: Session | null, id: string): Promise<ResponseRevisionRow[]> {
      const s = allow(session, "viewer");
      const [row] = await db.select({ id: responses.id }).from(responses).where(mine(s, id));
      if (!row) throw notFound();
      return db.select().from(responseRevisions).where(eq(responseRevisions.responseId, id)).orderBy(desc(responseRevisions.revision));
    },

    /** Moves a response to another of its form's stages. */
    async setStatus(session: Session | null, id: string, status: string) {
      const s = allow(session, "editor");
      return change(s, id, moving(status));
    },

    /** Records a decision. Some outcomes need a reason (the form's `reasonRequiredFor`). */
    async decide(session: Session | null, id: string, outcome: string, reason: string | null) {
      const s = allow(session, "editor");
      const why = reason?.trim() || null;
      if (why && why.length > MAX_REASON_LENGTH) throw new InboxError("invalid", "Keep the reason under 2,000 characters.");
      return change(s, id, (row, workflow) => {
        mustBeOpen(row, "recording a decision");
        if (row.outcome) throw new InboxError("conflict", `A decision ("${row.outcome}") is already recorded. Undo it first.`);
        const problem = decisionProblem(workflow, outcome, why);
        if (problem) throw new InboxError("invalid", problem);
        return { type: "outcome_recorded", detail: { outcome, reason: why }, set: { outcome, outcomeReason: why } };
      });
    },

    /**
     * Makes a new link for whoever's turn it is to fill in their part. The one they had stops
     * working; what they'd saved stays. Returns it once: only a hash is kept.
     */
    async invite(session: Session | null, id: string, email: string | null = null): Promise<{ link: NextPart; formId: string; slug: string; definition: FormDefinition }> {
      const s = allow(session, "editor");
      return db.transaction(async (tx) => {
        const [row] = await tx.select().from(responses).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        const turn = nextUp(row.participants);
        if (!turn) throw new InboxError("conflict", "Everyone has sent their part.");
        mustBeOpen(row, "asking someone to fill in their part");
        if (row.outcome) throw new InboxError("conflict", "A decision has been recorded. Undo it before asking someone to fill in their part.");
        if (row.redactedFields.length) throw new InboxError("conflict", "Some answers have been redacted, so the rest can't be filled in any more.");
        const [form] = await tx.select({ slug: forms.slug, definition: formVersions.definition }).from(forms).innerJoin(formVersions, and(eq(formVersions.formId, forms.id), eq(formVersions.version, row.formVersion))).where(eq(forms.id, row.formId));
        const at = new Date();
        const { link } = await newPartLink(tx, row, turn.id, form!.definition, at, email);
        await tx.insert(responseActivity).values({ id: newId("act"), responseId: id, at, actorType: "user", actorId: s.user.id, type: "part_invited", detail: { role: turn.role } });
        return { link, formId: row.formId, ...form! };
      });
    },

    /** Takes back a decision. The old outcome and reason stay in the activity log. */
    async undoDecision(session: Session | null, id: string) {
      const s = allow(session, "editor");
      return change(s, id, (row) => {
        mustBeOpen(row, "undoing its decision");
        if (!row.outcome) throw new InboxError("conflict", "There's no decision to undo.");
        return { type: "outcome_undone", detail: { outcome: row.outcome, reason: row.outcomeReason }, set: { outcome: null, outcomeReason: null } };
      });
    },

    /** Assigns the response to a workspace member, or to nobody with `null`. */
    async assign(session: Session | null, id: string, userId: string | null) {
      const s = allow(session, "editor");
      mustBeMember(s, userId);
      return change(s, id, assigning(userId));
    },

    /** Closing keeps the stage and decision as they were, so reopening puts it back where it was. */
    async close(session: Session | null, id: string) {
      const s = allow(session, "editor");
      return change(s, id, closing);
    },

    async reopen(session: Session | null, id: string) {
      const s = allow(session, "editor");
      return change(s, id, reopening);
    },

    /** Closes several responses, each on its own, so that one that can't be doesn't stop the rest. */
    closeMany: (session: Session | null, ids: string[]) => many(session, ids, (s, id) => change(s, id, closing)),
    reopenMany: (session: Session | null, ids: string[]) => many(session, ids, (s, id) => change(s, id, reopening)),
    /** Assigns several responses to one workspace member, or nobody. */
    assignMany: (session: Session | null, ids: string[], userId: string | null) => many(session, ids, (s, id) => change(s, id, assigning(userId)), (s) => mustBeMember(s, userId)),
    /** Moves several responses to a stage. They can be from different forms: one without that stage says so. */
    moveMany: (session: Session | null, ids: string[], status: string) => many(session, ids, (s, id) => change(s, id, moving(status))),

    /** Internal notes are for the team. They are never shown to the respondent. */
    async addNote(session: Session | null, id: string, body: string) {
      const s = allow(session, "editor");
      const text = noteText(body);
      return db.transaction(async (tx) => {
        const [row] = await tx.select({ id: responses.id }).from(responses).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        const noteId = newId("note");
        const [note] = await tx.insert(responseNotes).values({ id: noteId, responseId: id, authorId: s.user.id, body: text }).returning();
        await tx.insert(responseActivity).values({ id: newId("act"), responseId: id, actorType: "user", actorId: s.user.id, type: "note_added", detail: { noteId } });
        return note!;
      });
    },

    /** Changes a note. Only the person who wrote it can. */
    async editNote(session: Session | null, noteId: string, body: string) {
      const s = allow(session, "editor");
      const text = noteText(body);
      const [found] = await db
        .select({ note: responseNotes })
        .from(responseNotes)
        .innerJoin(responses, eq(responses.id, responseNotes.responseId))
        .where(and(eq(responseNotes.id, noteId), eq(responses.workspaceId, s.workspaceId)));
      if (!found) throw new InboxError("not_found", "That note doesn't exist.");
      if (found.note.authorId !== s.user.id) throw new InboxError("invalid", "Only the person who wrote a note can change it.");
      const [note] = await db.update(responseNotes).set({ body: text, editedAt: new Date() }).where(eq(responseNotes.id, noteId)).returning();
      return note!;
    },

    /**
     * Deletes a response with its notes and history (admins only, e.g. for a
     * privacy request). Its uploads are detached and marked stale, so the next
     * clean-up removes them from storage.
     */
    async remove(session: Session | null, id: string) {
      const s = allow(session, "admin");
      await db.transaction(async (tx) => {
        const [row] = await tx.select({ id: responses.id, formId: responses.formId, workspaceId: responses.workspaceId }).from(responses).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        await queueDeleted(tx, [row], s.user.id, new Date());
        await tx.update(files).set({ responseId: null, createdAt: new Date(0) }).where(eq(files.responseId, id));
        await tx.delete(responses).where(eq(responses.id, id));
      });
    },

    /** What there is to redact (`"all"`), or what choosing some of it would take out. Admins only. */
    async redactionPlan(session: Session | null, id: string, choice: RedactionChoice): Promise<RedactionPlan> {
      const s = allow(session, "admin");
      const [row] = await db.select().from(responses).where(mine(s, id));
      if (!row) throw notFound();
      return (await planFor(db, row, choice)).plan;
    },

    /**
     * Takes answers out for good while the response, its stage, decision and history stay
     * (admins only, e.g. for a privacy request). They go from earlier revisions too, with
     * calculated values worked out from them. Files are detached and marked stale, as in
     * `remove`. The activity log says which questions, never what they said.
     */
    async redact(session: Session | null, id: string, choice: RedactionChoice): Promise<RedactionPlan> {
      const s = allow(session, "admin");
      return db.transaction(async (tx) => {
        const [row] = await tx.select().from(responses).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        const { plan, prepared, revisions, reach, all } = await planFor(tx, row, choice);
        if (!plan.fields.length && !plan.files.length && !plan.notes) throw new InboxError("conflict", "There's nothing there to redact.");
        const without = (data: ResponseData): ResponseData => (all ? {} : withoutAnswers(prepared, data, reach));
        const fieldIds = plan.fields.map((f) => f.id);
        const at = new Date();
        const redactedFields = [...new Set([...row.redactedFields, ...fieldIds])];
        await redactDeliveries(tx, id, without, redactedFields, all);
        // Nobody can carry on with it now, so what they had only saved goes as well.
        const links = await tx.delete(participantLinks).where(eq(participantLinks.responseId, id)).returning();
        const unsent = links.flatMap((l) => fileIdsIn(l.draft));
        if (unsent.length) await tx.update(files).set({ responseId: null, createdAt: new Date(0) }).where(inArray(files.id, unsent));
        await tx
          .update(responses)
          .set({ data: without(row.data), summary: summarise(prepared.definition, without(row.data)), redactedFields, updatedAt: at, ...(all ? { participants: withoutEmails(row.participants) } : {}) })
          .where(eq(responses.id, id));
        for (const r of revisions) await tx.update(responseRevisions).set({ data: without(r.data) }).where(and(eq(responseRevisions.responseId, id), eq(responseRevisions.revision, r.revision)));
        if (plan.files.length) await tx.update(files).set({ responseId: null, createdAt: new Date(0) }).where(inArray(files.id, plan.files.map((f) => f.id)));
        if (plan.notes) await tx.update(responseNotes).set({ body: REDACTED_NOTE }).where(eq(responseNotes.responseId, id));
        await tx.insert(responseActivity).values({ id: newId("act"), responseId: id, at, actorType: "user", actorId: s.user.id, type: "redacted", detail: { fieldIds, ...(plan.notes ? { notes: true } : {}) } });
        return plan;
      });
    },

    /**
     * Every response to a form matching the filters (default: all of them), as
     * CSV or JSON. Editors and admins only. Each exported response gets an
     * "exported" entry in its activity log, so there's a record of who took a copy.
     */
    async exportResponses(session: Session | null, formId: string, format: ExportFormat, query: Omit<InboxQuery, "formId" | "page"> = {}) {
      const s = allow(session, "editor");
      const [form] = await db
        .select({ id: forms.id, slug: forms.slug, title: sql<string>`${forms.draft} ->> 'title'` })
        .from(forms)
        .where(and(eq(forms.id, formId), eq(forms.workspaceId, s.workspaceId)));
      if (!form) throw new InboxError("not_found", "That form doesn't exist, or it's in another workspace.");
      const { where } = filterFor(s, { group: "all", ...query, formId });
      const rows = await db.select().from(responses).where(where).orderBy(asc(responses.submittedAt), asc(responses.id));
      const now = new Date();
      const name = namer(s);

      let body: string;
      if (format === "json") {
        body = JSON.stringify(
          { format: "docket.responses", formatVersion: 1, form: { id: form.id, title: form.title }, exportedAt: now.toISOString(), responses: rows.map(toResponseRecord) },
          null,
          2,
        );
      } else {
        const versions = await db.select({ definition: formVersions.definition }).from(formVersions).where(eq(formVersions.formId, formId)).orderBy(desc(formVersions.version));
        const answers = answerColumns(
          versions.map((v) => v.definition),
          rows.map((r) => r.data),
        );
        const iso = (d: Date | null) => (d ? d.toISOString() : "");
        const fixed = ["reference", "response_id", "submitted_at", "form_version", "revision", "status", "outcome", "outcome_reason", "closed_at", "assignee", "over_limit", "redacted_fields", "participants"];
        body = toCsv([
          [...fixed, ...answers.headers],
          ...rows.map((r) => [
            responseReference(r.id),
            r.id,
            iso(r.submittedAt),
            String(r.formVersion),
            String(r.revision),
            r.status ?? "",
            r.outcome ?? "",
            r.outcomeReason ?? "",
            iso(r.closedAt),
            name(r.assigneeId) ?? "",
            String(r.overLimit),
            r.redactedFields.join("; "),
            // One person says nothing that isn't in the other columns.
            r.participants.length > 1 ? JSON.stringify(r.participants) : "",
            ...answers.cells(r.data),
          ]),
        ]);
      }

      for (let i = 0; i < rows.length; i += 1000) {
        await db.insert(responseActivity).values(
          rows.slice(i, i + 1000).map((r) => ({ id: newId("act"), responseId: r.id, at: now, actorType: "user" as const, actorId: s.user.id, type: "exported", detail: { format } })),
        );
      }
      return {
        filename: exportFilename(form.slug, format, now),
        contentType: format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
        body,
        count: rows.length,
      };
    },

    /** An uploaded file on a response in this workspace, for downloading. */
    async file(session: Session | null, fileId: string): Promise<FileRow> {
      const s = allow(session, "viewer");
      const [row] = await db
        .select({ f: files })
        .from(files)
        .innerJoin(responses, eq(responses.id, files.responseId))
        .where(and(eq(files.id, fileId), eq(files.workspaceId, s.workspaceId), eq(responses.state, "submitted")));
      if (!row) throw new InboxError("not_found", "That file doesn't exist, or it's in another workspace.");
      return row.f;
    },
  };
}

/**
 * Retention: deletes submitted responses older than their form's
 * `retention.deleteAfterDays` (from the latest published version). Run by
 * the clean-up job. Uploads are detached and marked stale, as in `remove`.
 * A shorter limit counts for responses already here, from the next run.
 */
export async function applyRetention(db: Database, now = new Date(), batch = DELETE_BATCH): Promise<number> {
  const kept = await db
    .select({ id: forms.id, days: sql<number | null>`(${formVersions.definition} -> 'settings' -> 'retention' ->> 'deleteAfterDays')::int` })
    .from(forms)
    .innerJoin(formVersions, and(eq(formVersions.formId, forms.id), eq(formVersions.version, forms.publishedVersion)));
  let removed = 0;
  for (const f of kept) {
    if (!f.days) continue;
    const cutoff = new Date(now.getTime() - f.days * 86_400_000);
    for (let count = batch; count === batch; ) {
      count = await db.transaction(async (tx) => {
        const old = await tx
          .select({ id: responses.id, formId: responses.formId, workspaceId: responses.workspaceId })
          .from(responses)
          .where(and(eq(responses.formId, f.id), eq(responses.state, "submitted"), lt(responses.submittedAt, cutoff)))
          .limit(batch)
          .for("update");
        const ids = old.map((r) => r.id);
        if (!ids.length) return 0;
        await queueDeleted(tx, old, "system", now);
        await tx.update(files).set({ responseId: null, createdAt: new Date(0) }).where(inArray(files.responseId, ids));
        await tx.delete(responses).where(inArray(responses.id, ids));
        await tx
          .insert(retentionLog)
          .values({ formId: f.id, day: now.toISOString().slice(0, 10), count: ids.length })
          .onConflictDoUpdate({ target: [retentionLog.formId, retentionLog.day], set: { count: sql`${retentionLog.count} + ${ids.length}` } });
        return ids.length;
      });
      removed += count;
    }
  }
  return removed;
}

function labelOf({ index }: PreparedForm, state: ReturnType<typeof evaluateForm>, id: string): string {
  const { field } = index.fields.get(id)!;
  // Inside a group there's no one row to fill placeholders in from, so those are left blank.
  return ("label" in field && field.label && state.render(field.label).trim()) || id;
}

function noteText(body: string): string {
  const text = body.trim();
  if (!text) throw new InboxError("invalid", "Write something in the note first.");
  if (text.length > MAX_NOTE_LENGTH) throw new InboxError("invalid", "Keep notes under 10,000 characters.");
  return text;
}

export type InboxService = ReturnType<typeof createInboxService>;
