/**
 * Docket's tables. Every name is prefixed `docket_`. Workspace and user IDs are
 * plain text: the platform owns those records, and Docket never joins to them.
 *
 * Form definitions and response answers are JSONB (their shape is the Zod
 * schema in `src/schema`). Everything the docket view filters or sorts on is an
 * ordinary indexed column.
 *
 * After changing this file, generate a migration:
 *   pnpm --filter @platform/docket db:generate
 * and commit the SQL. Never edit a migration that has been released.
 */
import type { WebhookEvent, WebhookPayload } from "../webhooks";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { FormDefinition, Section } from "../../schema/form";
import type { Participant, ResponseData } from "../../schema/response";

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const created = () => at("created_at").notNull().defaultNow();

/** A form. Owned by a workspace; `createdBy` is history and grants nothing. */
export const forms = pgTable(
  "docket_forms",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    /** The respondent link `/f/<slug>`. Unique across the platform. */
    slug: text("slug").notNull(),
    /** The working copy. Editing only ever changes this. */
    draft: jsonb("draft").$type<FormDefinition>().notNull(),
    draftUpdatedAt: at("draft_updated_at").notNull().defaultNow(),
    /** Latest published version number, or null if never published. */
    publishedVersion: integer("published_version"),
    /** Closed forms show their closed message and take no new responses. */
    closed: boolean("closed").notNull().default(false),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("docket_forms_slug_key").on(t.slug),
    index("docket_forms_workspace_idx").on(t.workspaceId, t.updatedAt),
    check("docket_forms_slug_format", sql`${t.slug} ~ '^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$'`),
    check("docket_forms_published_version_positive", sql`${t.publishedVersion} IS NULL OR ${t.publishedVersion} >= 1`),
  ],
);

/** An immutable published snapshot. Rows are only ever inserted. */
export const formVersions = pgTable(
  "docket_form_versions",
  {
    formId: text("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    definition: jsonb("definition").$type<FormDefinition>().notNull(),
    publishedBy: text("published_by").notNull(),
    publishedAt: at("published_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.formId, t.version] }), check("docket_form_versions_version_positive", sql`${t.version} >= 1`)],
);

/** What signs a form's prefilled links. Kept apart from the form, so that nothing reading a form comes across it. */
export const prefillKeys = pgTable("docket_prefill_keys", {
  formId: text("form_id")
    .primaryKey()
    .references(() => forms.id, { onDelete: "cascade" }),
  key: text("key").notNull(),
  createdAt: created(),
});

/** One submission or in-progress attempt. See ResponseRecord. */
export const responses = pgTable(
  "docket_responses",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    formId: text("form_id").notNull(),
    /** The version it was filled against. Never changes. */
    formVersion: integer("form_version").notNull(),
    state: text("state", { enum: ["partial", "submitted"] }).notNull(),
    status: text("status"),
    outcome: text("outcome"),
    outcomeReason: text("outcome_reason"),
    closedAt: at("closed_at"),
    assigneeId: text("assignee_id"),
    revision: integer("revision").notNull().default(1),
    data: jsonb("data").$type<ResponseData>().notNull().default({}),
    participants: jsonb("participants").$type<Participant[]>().notNull().default([]),
    startedAt: at("started_at").notNull().defaultNow(),
    submittedAt: at("submitted_at"),
    lastSavedAt: at("last_saved_at").notNull().defaultNow(),
    lastPageId: text("last_page_id"),
    /** When it got to the stage it's at. Null until it's submitted. */
    stageChangedAt: at("stage_changed_at"),
    /** The first short answers, usually a name, to tell responses apart and sort them by. Null if not worked out yet. */
    summary: text("summary"),
    /** The question they were at, if the form asks one at a time. */
    lastFieldId: text("last_field_id"),
    prefilledFields: jsonb("prefilled_fields").$type<string[]>().notNull().default([]),
    /** Questions whose answers were taken out for good. */
    redactedFields: jsonb("redacted_fields").$type<string[]>().notNull().default([]),
    /** Saved after the workspace passed a plan limit. Still saved, still visible. */
    overLimit: boolean("over_limit").notNull().default(false),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "docket_responses_form_version_fk", columns: [t.formId, t.formVersion], foreignColumns: [formVersions.formId, formVersions.version] }).onDelete(
      "restrict",
    ),
    // The inbox: newest submitted first, filtered by form, stage, decision, assignee.
    index("docket_responses_inbox_idx").on(t.formId, t.submittedAt.desc()).where(sql`${t.state} = 'submitted'`),
    index("docket_responses_waiting_idx").on(t.workspaceId, t.stageChangedAt).where(sql`${t.state} = 'submitted' AND ${t.closedAt} IS NULL AND ${t.outcome} IS NULL`),
    index("docket_responses_status_idx").on(t.formId, t.status, t.outcome, t.closedAt),
    index("docket_responses_assignee_idx").on(t.workspaceId, t.assigneeId),
    // Retention clean-up of abandoned partials.
    index("docket_responses_partial_idx").on(t.lastSavedAt).where(sql`${t.state} = 'partial'`),
    check("docket_responses_state", sql`${t.state} IN ('partial', 'submitted')`),
    check(
      "docket_responses_submitted_fields",
      sql`(${t.state} = 'partial' AND ${t.status} IS NULL AND ${t.submittedAt} IS NULL AND ${t.outcome} IS NULL AND ${t.closedAt} IS NULL)
       OR (${t.state} = 'submitted' AND ${t.status} IS NOT NULL AND ${t.submittedAt} IS NOT NULL)`,
    ),
    check("docket_responses_reason_needs_outcome", sql`${t.outcomeReason} IS NULL OR ${t.outcome} IS NOT NULL`),
    check("docket_responses_revision_positive", sql`${t.revision} >= 1`),
    check("docket_responses_data_object", sql`jsonb_typeof(${t.data}) = 'object'`),
  ],
);

/** Earlier answers, kept whenever a respondent edits a submitted response. */
export const responseRevisions = pgTable(
  "docket_response_revisions",
  {
    responseId: text("response_id")
      .notNull()
      .references(() => responses.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    data: jsonb("data").$type<ResponseData>().notNull(),
    /** A participant or user ID. */
    editedBy: text("edited_by"),
    editedAt: at("edited_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.responseId, t.revision] })],
);

export const ACTOR_TYPES = ["user", "respondent", "system"] as const;

/** Append-only history of a response: status changes, decisions, assignment, notes, edits. */
export const responseActivity = pgTable(
  "docket_response_activity",
  {
    id: text("id").primaryKey(),
    responseId: text("response_id")
      .notNull()
      .references(() => responses.id, { onDelete: "cascade" }),
    at: at("at").notNull().defaultNow(),
    actorType: text("actor_type", { enum: ACTOR_TYPES }).notNull(),
    /** User or participant ID; null for the system. */
    actorId: text("actor_id"),
    /** e.g. `submitted`, `status_changed`, `outcome_recorded`, `outcome_undone`, `assigned`, `closed`, `reopened`, `redacted`. */
    type: text("type").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index("docket_response_activity_response_idx").on(t.responseId, t.at),
    check("docket_response_activity_actor", sql`${t.actorType} IN ('user', 'respondent', 'system')`),
  ],
);

/** Internal notes. Never shown to the respondent. */
export const responseNotes = pgTable(
  "docket_response_notes",
  {
    id: text("id").primaryKey(),
    responseId: text("response_id")
      .notNull()
      .references(() => responses.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    createdAt: created(),
    editedAt: at("edited_at"),
  },
  (t) => [index("docket_response_notes_response_idx").on(t.responseId, t.createdAt), check("docket_response_notes_body", sql`length(${t.body}) BETWEEN 1 AND 10000`)],
);

/**
 * Save-and-resume links. Only a SHA-256 hash of the token is stored, so a
 * database leak can't be used to open someone's half-filled form.
 */
export const resumeTokens = pgTable(
  "docket_resume_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    responseId: text("response_id")
      .notNull()
      .references(() => responses.id, { onDelete: "cascade" }),
    expiresAt: at("expires_at").notNull(),
    /** Answers a signed link fixed, checked when they were saved. The resume link doesn't carry them. */
    locked: jsonb("locked").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: created(),
  },
  (t) => [index("docket_resume_tokens_response_idx").on(t.responseId), index("docket_resume_tokens_expiry_idx").on(t.expiresAt)],
);

/**
 * Links that let a respondent change what they sent. Only a SHA-256 hash of the token is kept,
 * as with resume links. There can be several: on the confirmation page, and in the receipt.
 */
/** Private links for the people who fill in a response after the first, one each, and what they've saved so far. */
export const participantLinks = pgTable(
  "docket_participant_links",
  {
    responseId: text("response_id")
      .notNull()
      .references(() => responses.id, { onDelete: "cascade" }),
    participantId: text("participant_id").notNull(),
    /** Making a new link replaces the old one. */
    tokenHash: text("token_hash").notNull(),
    expiresAt: at("expires_at").notNull(),
    /** Unfinished answers. They join the response once they're sent. */
    draft: jsonb("draft").$type<ResponseData>().notNull().default({}),
    lastPageId: text("last_page_id"),
    lastFieldId: text("last_field_id"),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.responseId, t.participantId] }), uniqueIndex("docket_participant_links_token_key").on(t.tokenHash)],
);

export const editTokens = pgTable(
  "docket_edit_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    responseId: text("response_id")
      .notNull()
      .references(() => responses.id, { onDelete: "cascade" }),
    expiresAt: at("expires_at").notNull(),
    createdAt: created(),
  },
  (t) => [index("docket_edit_tokens_response_idx").on(t.responseId), index("docket_edit_tokens_expiry_idx").on(t.expiresAt)],
);

/**
 * Uploaded files. `responseId` is null until the upload is attached to a
 * response; unattached uploads older than a day are removed.
 */
export const files = pgTable(
  "docket_files",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    formId: text("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    responseId: text("response_id").references(() => responses.id, { onDelete: "cascade" }),
    fieldId: text("field_id").notNull(),
    storageKey: text("storage_key").notNull(),
    name: text("name").notNull(),
    size: integer("size").notNull(),
    mimeType: text("mime_type").notNull(),
    /** SHA-256 of the content, hex. */
    sha256: text("sha256").notNull(),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("docket_files_storage_key").on(t.storageKey),
    index("docket_files_response_idx").on(t.responseId),
    index("docket_files_orphan_idx").on(t.createdAt).where(sql`${t.responseId} IS NULL`),
    check("docket_files_size", sql`${t.size} >= 0`),
  ],
);

/** Sections to put in forms. Forms take copies, so nothing points here. */
export const blocks = pgTable(
  "docket_blocks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    section: jsonb("section").$type<Section>().notNull(),
    createdBy: text("created_by").notNull(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("docket_blocks_workspace_idx").on(t.workspaceId)],
);
export type BlockRow = typeof blocks.$inferSelect;

/** Logos for forms' themes. They belong to the workspace, so that a form made from another's JSON keeps its logo. */
export const logos = pgTable(
  "docket_logos",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    /** When it was last chosen. */
    createdAt: created(),
  },
  (t) => [uniqueIndex("docket_logos_content").on(t.workspaceId, t.sha256)],
);

export const OUTBOX_KINDS = ["receipt", "new_response", "digest", "over_limit", "webhook_off"] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

/**
 * Mail waiting to go out. It's written from the response when it's sent, and
 * nothing it says is kept here, nor the address of a respondent. Deleting the
 * response takes its mail with it.
 */
export const outbox = pgTable(
  "docket_outbox",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    kind: text("kind", { enum: OUTBOX_KINDS }).notNull(),
    formId: text("form_id").references(() => forms.id, { onDelete: "cascade" }),
    responseId: text("response_id").references(() => responses.id, { onDelete: "cascade" }),
    /** The member it's for. Null for a respondent's receipt. */
    userId: text("user_id"),
    /** For a digest: how many responses, and since when. For a webhook that was turned off: which. */
    detail: jsonb("detail").$type<{ count?: number; since?: string; webhookId?: string; /** Whose part of the response came in, if not the first. */ person?: string; /** Which limit it's over. */ metric?: string }>().notNull().default({}),
    /** One of each, however often it's asked for. */
    dedupeKey: text("dedupe_key").notNull(),
    state: text("state", { enum: ["queued", "sending", "sent", "failed", "dropped"] }).notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    /** While it's being sent, when to take it that the sender stopped. */
    nextAttemptAt: at("next_attempt_at").notNull().defaultNow(),
    error: text("error"),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("docket_outbox_dedupe_key").on(t.dedupeKey),
    index("docket_outbox_due_idx").on(t.nextAttemptAt).where(sql`${t.state} IN ('queued', 'sending')`),
    index("docket_outbox_response_idx").on(t.responseId),
    index("docket_outbox_form_idx").on(t.formId),
    check("docket_outbox_for", sql`(${t.kind} = 'receipt') = (${t.userId} IS NULL)`),
  ],
);

/** Members who asked to be emailed about a form's responses. Not part of the form, so turning it off works at once. */
export const formWatchers = pgTable(
  "docket_form_watchers",
  {
    formId: text("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    mode: text("mode", { enum: ["each", "daily"] }).notNull(),
    /** Up to when a daily summary has covered. */
    summarisedAt: at("summarised_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.formId, t.userId] })],
);

/** Where a form's owner is told, by machine, what happens to its responses. */
export const webhooks = pgTable(
  "docket_webhooks",
  {
    id: text("id").primaryKey(),
    formId: text("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    /** What deliveries are signed with, encrypted. */
    secret: text("secret").notNull(),
    events: text("events").array().$type<WebhookEvent[]>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** Set when it was turned off for failing, rather than by someone. */
    disabledAt: at("disabled_at"),
    disabledReason: text("disabled_reason"),
    lastSentAt: at("last_sent_at"),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
  },
  (t) => [index("docket_webhooks_form_idx").on(t.formId)],
);

export interface WebhookAttempt {
  /** ISO 8601. */
  at: string;
  /** The answer's status, or null if there was none. */
  status: number | null;
  ms: number;
  /** Null if it got there. */
  error: string | null;
}

/** What is to be sent to webhooks, and what became of it. */
export const webhookDeliveries = pgTable(
  "docket_webhook_deliveries",
  {
    id: text("id").primaryKey(),
    webhookId: text("webhook_id")
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    event: text("event").$type<WebhookEvent | "ping">().notNull(),
    /** Not a reference: this outlasts the response, to say that it was deleted. */
    responseId: text("response_id"),
    /** What it says, answers included. Null once the response was deleted. */
    body: jsonb("body").$type<WebhookPayload>(),
    state: text("state", { enum: ["queued", "sending", "sent", "failed", "dropped"] }).notNull().default("queued"),
    /** Tries since it was queued, or turned on again. */
    tries: integer("tries").notNull().default(0),
    /** Every one there has been. */
    attempts: jsonb("attempts").$type<WebhookAttempt[]>().notNull().default([]),
    /** While it's being sent, when to take it that the sender stopped. */
    nextAttemptAt: at("next_attempt_at").notNull().defaultNow(),
    createdAt: created(),
  },
  (t) => [
    index("docket_webhook_deliveries_due_idx").on(t.nextAttemptAt).where(sql`${t.state} IN ('queued', 'sending')`),
    index("docket_webhook_deliveries_webhook_idx").on(t.webhookId, t.createdAt),
    index("docket_webhook_deliveries_response_idx").on(t.responseId),
    index("docket_webhook_deliveries_created_idx").on(t.createdAt),
  ],
);
export type WebhookRow = typeof webhooks.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

/** Admins who turned off emails about plan limits. */
export const limitMailOff = pgTable("docket_limit_mail_off", { workspaceId: text("workspace_id").notNull(), userId: text("user_id").notNull(), createdAt: created() }, (t) => [
  primaryKey({ columns: [t.workspaceId, t.userId] }),
]);

/** How far people get with a form: how many, by day, and nothing about who. */
export const formStats = pgTable(
  "docket_form_stats",
  {
    formId: text("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** In UTC. */
    day: date("day", { mode: "string" }).notNull(),
    /** "view", "start", "page", "leave", "submit", or for the time taken "timed" and "seconds". */
    metric: text("metric").notNull(),
    /** The page or question it's about, or "". */
    key: text("key").notNull().default(""),
    count: integer("count").notNull(),
  },
  (t) => [primaryKey({ columns: [t.formId, t.version, t.day, t.metric, t.key] })],
);

/** How many responses a form's own time limit deleted, by day. Nothing else is left of them. */
export const retentionLog = pgTable(
  "docket_retention_log",
  {
    formId: text("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    /** In UTC. */
    day: date("day", { mode: "string" }).notNull(),
    count: integer("count").notNull(),
  },
  (t) => [primaryKey({ columns: [t.formId, t.day] })],
);

/**
 * Rate limits and used spam challenges. A visitor is only ever an HMAC of their address, which
 * can't be turned back into it. Rows are deleted once they've expired.
 */
export const rateLimits = pgTable(
  "docket_rate_limits",
  {
    key: text("key").primaryKey(),
    /** When it was used, in milliseconds since 1970, the oldest first. Only as many as the limit. */
    hits: doublePrecision("hits").array().notNull(),
    /** Whether the last try was within the limit. */
    allowed: boolean("allowed").notNull(),
    expiresAt: at("expires_at").notNull(),
  },
  (t) => [index("docket_rate_limits_expiry_idx").on(t.expiresAt)],
);

/** When work that runs by itself last did, so that an admin can see it still does. */
export const jobRuns = pgTable("docket_job_runs", {
  name: text("name").primaryKey(),
  startedAt: at("started_at").notNull(),
  /** When it last got to the end with nothing going wrong. */
  finishedAt: at("finished_at"),
  error: text("error"),
  result: jsonb("result").$type<Record<string, number>>().notNull().default({}),
});

export type JobRunRow = typeof jobRuns.$inferSelect;
export type OutboxRow = typeof outbox.$inferSelect;
export type FormRow = typeof forms.$inferSelect;
export type NewFormRow = typeof forms.$inferInsert;
export type FormVersionRow = typeof formVersions.$inferSelect;
export type ResponseRow = typeof responses.$inferSelect;
export type NewResponseRow = typeof responses.$inferInsert;
export type ActivityRow = typeof responseActivity.$inferSelect;
export type ResponseRevisionRow = typeof responseRevisions.$inferSelect;
export type NoteRow = typeof responseNotes.$inferSelect;
export type FileRow = typeof files.$inferSelect;
