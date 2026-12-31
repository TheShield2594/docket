/**
 * Forms: create, edit the draft, publish, close, delete, import and export.
 *
 * Every call takes the signed-in session and checks the workspace role here,
 * so route handlers can't forget to. A form in another workspace looks the
 * same as a form that doesn't exist.
 */
import { randomBytes } from "node:crypto";
import type { Auth, Role, Session } from "@platform/auth";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { diffForPublish, type PublishDiff } from "../schema/diff";
import { CURRENT_SCHEMA_VERSION, formDefinitionSchema, type FormDefinition } from "../schema/form";
import { indexForm, PHONE_KEY_TAKEN, type Issue } from "../schema/structure";
import type { PreparedForm } from "../engine/evaluate";
import { linkable, paramOf, prefillAnswers, SIGNED_PARAM } from "../engine/prefill";
import { todayIn } from "../logic/dates";
import { isLocked } from "../schema/fields";
import { validateFormDefinition } from "../validate";
import { forms, formVersions, logos, prefillKeys, responses, retentionLog, type FormRow } from "./db/schema";
import { MAX_SIGNED, newKey, signAnswers } from "./prefill";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type FormErrorCode =
  | "not_found"
  | "invalid"
  | "conflict"
  | "invalid_slug"
  | "slug_taken"
  | "invalid_definition"
  | "stale"
  | "cannot_publish"
  | "has_responses"
  | "invalid_json"
  | "too_long";

export class FormError extends Error {
  override name = "FormError";
  constructor(
    readonly code: FormErrorCode,
    message: string,
    readonly issues: Issue[] = [],
  ) {
    super(message);
  }
}

/** Respondent links: 3–64 lowercase letters, digits and hyphens, not starting or ending with a hyphen. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

/** Turns a title into a link, e.g. "Household benefits (2027)" → "household-benefits-2027". */
export function slugify(title: string): string {
  const base = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return base.length >= 3 ? base : `form-${base}`.replace(/-+$/, "") || "form";
}

/** A one-page, empty form with the given title. */
export function starterDefinition(title: string): FormDefinition {
  return formDefinitionSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    title,
    pages: [{ id: "page_1", sections: [{ id: "section_1", fields: [] }] }],
  });
}

export interface FormSummary {
  id: string;
  slug: string;
  title: string;
  publishedVersion: number | null;
  closed: boolean;
  /** True when the draft has changed since the last publish (or was never published). */
  unpublishedChanges: boolean;
  updatedAt: Date;
  responses: number;
}

export interface DraftCheck {
  /** Problems that stop publishing. The draft is still saved. */
  errors: Issue[];
  warnings: Issue[];
}

export interface PublishPreview extends DraftCheck {
  diff: PublishDiff;
  /** The version publishing would create. */
  nextVersion: number;
  /** Pass both back to `publish` so it only goes ahead if nothing changed meanwhile. */
  draftUpdatedAt: string;
  basedOnVersion: number | null;
  canPublish: boolean;
}

export interface FormServiceDeps {
  db: Database;
  auth: Auth;
}

/** Shape errors, with paths, for input that failed the schema. */
function shapeIssues(input: unknown): Issue[] {
  const result = validateFormDefinition(input);
  /* v8 ignore next -- only called after the schema rejected the input */
  return result.ok ? [] : result.errors;
}

/** True if at least one field collects an answer (content blocks don't). */
function hasQuestions(def: FormDefinition): boolean {
  return def.pages.some((p) => p.sections.some((sec) => sec.fields.some((f) => f.type !== "content")));
}

const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return (err.code ?? err.cause?.code) === "23505";
};

/** Postgres keeps microseconds; JavaScript dates keep milliseconds. Compare at millisecond precision. */
const sameInstant = (a: Date, iso: string) => a.getTime() === new Date(iso).getTime();

export function createFormService({ db, auth }: FormServiceDeps) {
  function allow(session: Session | null, role: Role): Session {
    auth.requireWorkspaceRole(session, session?.workspaceId ?? "", role);
    return session!;
  }

  async function load(session: Session, formId: string): Promise<FormRow> {
    const [row] = await db
      .select()
      .from(forms)
      .where(and(eq(forms.id, formId), eq(forms.workspaceId, session.workspaceId)));
    if (!row) throw new FormError("not_found", "That form doesn't exist, or it's in another workspace.");
    return row;
  }

  async function publishedDefinitions(formId: string): Promise<FormDefinition[]> {
    const rows = await db.select({ definition: formVersions.definition }).from(formVersions).where(eq(formVersions.formId, formId)).orderBy(asc(formVersions.version));
    return rows.map((r) => r.definition);
  }

  function check(definition: FormDefinition): DraftCheck {
    const result = validateFormDefinition(definition);
    const errors = result.ok ? [] : [...result.errors];
    if (!hasQuestions(definition)) errors.push({ path: ["pages"], code: "no_questions", message: "Add at least one question before publishing." });
    return { errors, warnings: result.warnings };
  }

  /** IDs that can't be new in this version, though a version that has them already goes on working. */
  function reservedAnew(warnings: readonly Issue[], published: readonly FormDefinition[], draft: FormDefinition): Issue[] {
    const had = new Set(published.flatMap((def) => [...indexForm(def).fields.keys()]));
    const taken = warnings.filter((w) => w.code === PHONE_KEY_TAKEN);
    const at = new Map([...indexForm(draft).fields.values()].map((e) => [[...e.path, "id"].join("."), e.field.id]));
    return taken.filter((w) => !had.has(at.get(w.path.join("."))!)).map((w) => ({ ...w, severity: "error" as const }));
  }

  /** Postgres stores JSONB with its keys sorted; put them back in the schema's order for people to read. */
  const readable = <T extends { draft: FormDefinition }>(row: T): T => ({ ...row, draft: formDefinitionSchema.parse(row.draft) });

  /** Whether the workspace has this logo, which then stays until the transaction is over. */
  async function hasLogo(tx: Tx, workspaceId: string, id: string): Promise<boolean> {
    return (await tx.select({ id: logos.id }).from(logos).where(and(eq(logos.id, id), eq(logos.workspaceId, workspaceId))).for("share")).length > 0;
  }

  async function insertForm(session: Session, definition: FormDefinition, slug: string | undefined, on: Database | Tx = db): Promise<FormRow> {
    if (slug !== undefined && !SLUG_PATTERN.test(slug)) throw new FormError("invalid_slug", "Links use 3–64 lowercase letters, digits and hyphens.");
    const wanted = slug ?? slugify(definition.title);
    // Explicit slugs must be free; generated ones get a short suffix until they are.
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = attempt === 0 ? wanted : `${wanted.slice(0, 57)}-${randomBytes(3).toString("hex")}`;
      try {
        // A transaction of its own, as a taken link would end the one around it.
        const [row] = await on.transaction((tx) => tx.insert(forms).values({ id: newId("frm"), workspaceId: session.workspaceId, slug: candidate, draft: definition, createdBy: session.user.id }).returning());
        return row!;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        if (slug !== undefined) throw new FormError("slug_taken", `The link /f/${slug} is already used by another form.`);
      }
    }
    /* v8 ignore next -- five random suffixes colliding */
    throw new FormError("slug_taken", "Couldn't find a free link. Try choosing one.");
  }

  return {
    async list(session: Session | null): Promise<FormSummary[]> {
      const s = allow(session, "viewer");
      const latest = sql`(select v.definition from ${formVersions} v where v.form_id = ${forms.id} and v.version = ${forms.publishedVersion})`;
      return db
        .select({
          id: forms.id,
          slug: forms.slug,
          title: sql<string>`${forms.draft} ->> 'title'`,
          publishedVersion: forms.publishedVersion,
          closed: forms.closed,
          unpublishedChanges: sql<boolean>`${forms.publishedVersion} is null or ${forms.draft} is distinct from ${latest}`,
          updatedAt: forms.updatedAt,
          responses: sql<number>`(select count(*)::int from ${responses} where ${responses.formId} = ${forms.id} and ${responses.state} = 'submitted')`,
        })
        .from(forms)
        .where(eq(forms.workspaceId, s.workspaceId))
        .orderBy(desc(forms.updatedAt));
    },

    async get(session: Session | null, formId: string): Promise<FormRow & DraftCheck> {
      const s = allow(session, "viewer");
      const row = readable(await load(s, formId));
      return { ...row, ...check(row.draft) };
    },

    async create(session: Session | null, input: { title: string; slug?: string }): Promise<FormRow> {
      const s = allow(session, "editor");
      const title = input.title.trim();
      if (!title || title.length > 200) throw new FormError("invalid_definition", "Give the form a title of up to 200 characters.");
      return insertForm(s, starterDefinition(title), input.slug);
    },

    /** Creates a new draft form from exported JSON. Shape problems refuse the import; logic problems are reported. */
    async importJson(session: Session | null, json: string, slug?: string): Promise<FormRow & DraftCheck> {
      const s = allow(session, "editor");
      let raw: unknown;
      try {
        raw = JSON.parse(json);
      } catch {
        throw new FormError("invalid_json", "That isn't valid JSON. Export a form from Docket and import the file as it is.");
      }
      // Blocks can come with a form. They're not part of it: see blocks.ts.
      if (raw && typeof raw === "object" && "blocks" in raw) {
        const { blocks: _blocks, ...form } = raw as Record<string, unknown>;
        raw = form;
      }
      const shape = formDefinitionSchema.safeParse(raw);
      if (!shape.success) throw new FormError("invalid_definition", "That file isn't a Docket form definition.", shapeIssues(raw));
      const row = await db.transaction(async (tx) => {
        const { logo, ...theme } = shape.data.theme;
        // Another workspace's logo stays there.
        const known = logo && (await hasLogo(tx, s.workspaceId, logo.fileId));
        return insertForm(s, known ? shape.data : { ...shape.data, theme }, slug, tx);
      });
      return { ...row, ...check(row.draft) };
    },

    /**
     * Replaces the draft. Published versions never change. `expectedDraftUpdatedAt`
     * stops two editors overwriting each other: if the draft changed since it was
     * loaded, nothing is saved.
     */
    async saveDraft(session: Session | null, formId: string, input: unknown, expectedDraftUpdatedAt: string): Promise<FormRow & DraftCheck> {
      const s = allow(session, "editor");
      const shape = formDefinitionSchema.safeParse(input);
      if (!shape.success) throw new FormError("invalid_definition", "The draft isn't in the right shape, so it wasn't saved.", shapeIssues(input));
      const now = new Date();
      const [row] = await db.transaction(async (tx) => {
        const { logo } = shape.data.theme;
        if (logo && !(await hasLogo(tx, s.workspaceId, logo.fileId))) throw new FormError("invalid_definition", "The form's logo isn't here any more. Choose it again under Theme, or remove it.");
        return tx
          .update(forms)
          .set({ draft: shape.data, draftUpdatedAt: now, updatedAt: now })
          .where(
            and(
              eq(forms.id, formId),
              eq(forms.workspaceId, s.workspaceId),
              sql`date_trunc('milliseconds', ${forms.draftUpdatedAt}) = ${new Date(expectedDraftUpdatedAt).toISOString()}::timestamptz`,
            ),
          )
          .returning();
      });
      if (!row) {
        await load(s, formId); // not_found if it isn't there at all
        throw new FormError("stale", "Someone else changed this form since you opened it. Reload to see their changes.");
      }
      return { ...readable(row), ...check(row.draft) };
    },

    /** What publishing now would do. Changes nothing. */
    async previewPublish(session: Session | null, formId: string): Promise<PublishPreview> {
      const s = allow(session, "editor");
      const row = await load(s, formId);
      const checked = check(row.draft);
      const published = await publishedDefinitions(formId);
      const diff = diffForPublish(published, row.draft);
      checked.errors.push(...reservedAnew(checked.warnings, published, row.draft));
      return {
        ...checked,
        diff,
        nextVersion: (row.publishedVersion ?? 0) + 1,
        draftUpdatedAt: row.draftUpdatedAt.toISOString(),
        basedOnVersion: row.publishedVersion,
        canPublish: checked.errors.length === 0 && !diff.blocked,
      };
    },

    /**
     * Publishes the draft as a new, immutable version, only if the draft and the
     * latest version are exactly what the owner reviewed in `previewPublish`.
     */
    async publish(session: Session | null, formId: string, reviewed: { draftUpdatedAt: string; basedOnVersion: number | null }): Promise<{ version: number }> {
      const s = allow(session, "editor");
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(forms)
          .where(and(eq(forms.id, formId), eq(forms.workspaceId, s.workspaceId)))
          .for("update");
        if (!row) throw new FormError("not_found", "That form doesn't exist, or it's in another workspace.");
        if (!sameInstant(row.draftUpdatedAt, reviewed.draftUpdatedAt) || row.publishedVersion !== reviewed.basedOnVersion) {
          throw new FormError("stale", "The form changed after you reviewed it. Review the changes again before publishing.");
        }
        const validated = validateFormDefinition(row.draft);
        if (!validated.ok) throw new FormError("cannot_publish", "Fix the problems in the form before publishing.", validated.errors);
        if (!hasQuestions(validated.definition)) throw new FormError("cannot_publish", "Add at least one question before publishing.");
        const history = await tx.select({ definition: formVersions.definition }).from(formVersions).where(eq(formVersions.formId, formId)).orderBy(asc(formVersions.version));
        const published = history.map((v) => v.definition);
        const reserved = reservedAnew(validated.warnings, published, validated.definition);
        if (reserved.length) throw new FormError("cannot_publish", "Fix the problems in the form before publishing.", reserved);
        const diff = diffForPublish(published, validated.definition);
        if (diff.blocked) throw new FormError("cannot_publish", "Some changes would mix two kinds of answer under one field ID. Review the blocked changes.");
        const version = (row.publishedVersion ?? 0) + 1;
        await tx.insert(formVersions).values({ formId, version, definition: validated.definition, publishedBy: s.user.id });
        await tx.update(forms).set({ publishedVersion: version, updatedAt: new Date() }).where(eq(forms.id, formId));
        return { version };
      });
    },

    /** The key that signs this form's prefilled links, made the first time it's asked for. */
    async prefillKey(session: Session | null, formId: string): Promise<string> {
      const s = allow(session, "editor");
      await load(s, formId);
      await db.insert(prefillKeys).values({ formId, key: newKey() }).onConflictDoNothing();
      const [row] = await db.select({ key: prefillKeys.key }).from(prefillKeys).where(eq(prefillKeys.formId, formId));
      return row!.key;
    },

    /** Replaces the key. Links signed with the old one no longer fill anything in. */
    async replacePrefillKey(session: Session | null, formId: string): Promise<void> {
      const s = allow(session, "editor");
      await load(s, formId);
      const fresh = { key: newKey(), createdAt: new Date() };
      await db.insert(prefillKeys).values({ formId, ...fresh }).onConflictDoUpdate({ target: prefillKeys.formId, set: fresh });
    },

    /**
     * A link to the published form with these answers filled in, by field ID and as
     * they'd be typed in a link. Locked questions' answers are signed. If the form
     * wouldn't accept some, it says which instead.
     */
    async prefillLink(session: Session | null, formId: string, answers: Readonly<Record<string, string>>, now = new Date()): Promise<{ ok: true; path: string } | { ok: false; refused: string[] }> {
      const s = allow(session, "editor");
      const { slug } = await load(s, formId);
      const form = await findPublishedForm(db, slug);
      if (!form) throw new FormError("not_found", "Publish the form first. Links open the published version.");
      const prepared = preparePublished(form.id, form.version, form.definition);
      const params: Record<string, string> = {};
      const signed: Record<string, string> = {};
      const asked: string[] = [];
      for (const field of linkable(form.definition)) {
        const value = Object.hasOwn(answers, field.id) ? String(answers[field.id]).trim() : "";
        if (!value) continue;
        asked.push(field.id);
        const param = paramOf(field);
        // Signed answers go by question, so that's also the way for one whose parameter is taken.
        if (param === null || param === SIGNED_PARAM || (params[param] ?? value) !== value) signed[field.id] = value;
        else params[param] = value;
      }
      const token = Object.keys(signed).length ? signAnswers(await this.prefillKey(session, formId), signed) : null;
      if (token && token.length > MAX_SIGNED) throw new FormError("too_long", "These answers are too long for a link. Shorten them, or leave some out.");
      // By the form's own date, as when it's opened.
      const taken = prefillAnswers(prepared, { params, signed: token ? signed : null }, { today: todayIn(form.definition.settings.timezone ?? "UTC", now) });
      const refused = asked.filter((id) => taken[id] === undefined);
      if (refused.length) return { ok: false, refused };
      const query = new URLSearchParams(params);
      if (token) query.set(SIGNED_PARAM, token);
      return { ok: true, path: `/f/${slug}${query.size ? `?${query}` : ""}` };
    },

    async setClosed(session: Session | null, formId: string, closed: boolean): Promise<FormRow> {
      const s = allow(session, "editor");
      await load(s, formId);
      const [row] = await db.update(forms).set({ closed, updatedAt: new Date() }).where(eq(forms.id, formId)).returning();
      return row!;
    },

    /** Changes the respondent link. The old link stops working at once. */
    async changeSlug(session: Session | null, formId: string, slug: string): Promise<FormRow> {
      const s = allow(session, "editor");
      if (!SLUG_PATTERN.test(slug)) throw new FormError("invalid_slug", "Links use 3–64 lowercase letters, digits and hyphens.");
      await load(s, formId);
      try {
        const [row] = await db.update(forms).set({ slug, updatedAt: new Date() }).where(eq(forms.id, formId)).returning();
        return row!;
      } catch (e) {
        if (isUniqueViolation(e)) throw new FormError("slug_taken", `The link /f/${slug} is already used by another form.`);
        /* v8 ignore next */
        throw e;
      }
    },

    /** Deletes a form and its published versions. Refused while it has any responses. */
    async remove(session: Session | null, formId: string): Promise<void> {
      const s = allow(session, "admin");
      await load(s, formId);
      const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(responses).where(eq(responses.formId, formId));
      if (n > 0) {
        throw new FormError(
          "has_responses",
          `This form has ${n} ${n === 1 ? "response" : "responses"}. Export and delete them first; a form is never deleted together with its responses.`,
        );
      }
      await db.delete(forms).where(eq(forms.id, formId));
    },

    /** The draft, or a published version, as JSON for download. */
    /**
     * Every field ID used by any published version. Responses are stored under
     * these, so the builder locks them: renaming one would orphan its answers.
     */
    async publishedFieldIds(session: Session | null, formId: string): Promise<string[]> {
      const s = allow(session, "viewer");
      await load(s, formId);
      const rows = await db.select({ definition: formVersions.definition }).from(formVersions).where(eq(formVersions.formId, formId));
      const ids = new Set<string>();
      for (const r of rows) for (const id of indexForm(r.definition).fields.keys()) ids.add(id);
      return [...ids].sort();
    },

    /** How many responses the form's time limit has deleted, by day, the latest first. */
    async expired(session: Session | null, formId: string, most = 30): Promise<{ day: string; count: number }[]> {
      await load(allow(session, "viewer"), formId);
      return db.select({ day: retentionLog.day, count: retentionLog.count }).from(retentionLog).where(eq(retentionLog.formId, formId)).orderBy(desc(retentionLog.day)).limit(most);
    },

    async exportJson(session: Session | null, formId: string, version?: number): Promise<{ filename: string; json: string }> {
      const s = allow(session, "viewer");
      const row = await load(s, formId);
      let definition = row.draft;
      if (version !== undefined) {
        const [v] = await db
          .select({ definition: formVersions.definition })
          .from(formVersions)
          .where(and(eq(formVersions.formId, formId), eq(formVersions.version, version)));
        if (!v) throw new FormError("not_found", `Version ${version} hasn't been published.`);
        definition = v.definition;
      }
      const ordered = formDefinitionSchema.parse(definition);
      return { filename: `${row.slug}${version ? `-v${version}` : "-draft"}.json`, json: `${JSON.stringify(ordered, null, 2)}\n` };
    },
  };
}

export type FormService = ReturnType<typeof createFormService>;

/**
 * The published definition behind a respondent link, or null. Not scoped to a
 * workspace: the link is public. Missing and unpublished forms look the same.
 */
export async function findPublishedForm(db: Database, slug: string) {
  if (!SLUG_PATTERN.test(slug)) return null;
  const [row] = await db
    .select({ id: forms.id, workspaceId: forms.workspaceId, closed: forms.closed, version: formVersions.version, definition: formVersions.definition })
    .from(forms)
    .innerJoin(formVersions, and(eq(formVersions.formId, forms.id), eq(formVersions.version, forms.publishedVersion)))
    .where(eq(forms.slug, slug))
    .limit(1);
  return row ?? null;
}

const prepared = new Map<string, PreparedForm>();

/**
 * A published version ready for the engine (index and evaluation order), cached
 * per form version since published versions never change.
 */
export function preparePublished(formId: string, version: number, definition: FormDefinition): PreparedForm {
  const key = `${formId}@${version}`;
  const hit = prepared.get(key);
  if (hit) return hit;
  const result = validateFormDefinition(definition);
  /* v8 ignore next -- publishing only stores definitions that pass this check */
  if (!result.ok) throw new Error(`Published version ${key} doesn't validate: ${result.errors[0]?.message}`);
  const ready: PreparedForm = { definition: result.definition, index: result.index, order: result.order };
  if (prepared.size >= 200) prepared.delete(prepared.keys().next().value!);
  prepared.set(key, ready);
  return ready;
}
