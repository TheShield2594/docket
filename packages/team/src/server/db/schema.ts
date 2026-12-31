/**
 * The team apps' tables, all prefixed `team_`. Workspace and user IDs are plain
 * text: the platform owns those records.
 *
 * After changing this file: `pnpm --filter @platform/team db:generate`, and
 * commit the SQL. Never edit a migration that has been released.
 */
import { PROVIDERS, type Provider } from "@platform/llm/model";
import { sql, type SQL } from "drizzle-orm";
import { bigint, bigserial, boolean, check, customType, date, doublePrecision, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { PullChecks, PullState } from "../../model";
import type { CallState } from "../../call-rules";
import type { NoteAnchor } from "../../note-anchor";
import type { BookingMode, BookingQuestion, SpecialHours, WeekHours } from "../../booking";
import { DEFAULT_REMINDER, type CalendarColour, type EventTemplate } from "../../calendar";
import { CONTACT_STAGES, TASK_STATUSES } from "../../model";
import { NOTIFICATION_TYPES, type InboxSource, type NoticeKind, type NotificationType } from "../../notices";
import type { PlanKind } from "../../day";
import type { TaskView } from "../../tasks";
import type { CrmData, CrmFieldType, CrmKind, CrmView } from "../../crm";
import type { RowData, RowTemplate, SavedConfig, TableField } from "../../table";

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date", precision: 3 });
const created = () => at("created_at").notNull().defaultNow();
const workspace = () => text("workspace_id").notNull();
/** In the trash since then, and who put it there. Still kept, but only the trash shows it. */
const trash = { deletedAt: at("deleted_at"), deletedBy: text("deleted_by") };
const bytes = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (v) => Buffer.from(v),
  fromDriver: (v) => new Uint8Array(v),
});

/**
 * Finds any part of a text quickly, so `ILIKE '%…%'` doesn't read every row. It
 * needs three letters or more to go on: shorter searches read them all.
 */
const searchable = (name: string, text: AnyPgColumn | SQL) => index(name).using("gin", sql`${text} gin_trgm_ops`);

/** Per-workspace numbering, for references like T-12. */
export const counters = pgTable("team_counters", { workspaceId: workspace(), name: text("name").notNull(), value: integer("value").notNull() }, (t) => [
  primaryKey({ columns: [t.workspaceId, t.name] }),
]);

/* ---- Tasks ---- */

export const projects = pgTable(
  "team_projects",
  { id: text("id").primaryKey(), workspaceId: workspace(), name: text("name").notNull(), archivedAt: at("archived_at"), createdBy: text("created_by").notNull(), createdAt: created() },
  (t) => [index("team_projects_workspace_idx").on(t.workspaceId)],
);

/** Parts of a project, in the order people put them. */
export const taskSections = pgTable(
  "team_task_sections",
  { id: text("id").primaryKey(), workspaceId: workspace(), projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }), name: text("name").notNull(), position: doublePrecision("position").notNull(), createdBy: text("created_by").notNull(), createdAt: created() },
  (t) => [index("team_task_sections_project_idx").on(t.projectId, t.position)],
);
export type TaskSectionRow = typeof taskSections.$inferSelect;

export const tasks = pgTable(
  "team_tasks",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    status: text("status", { enum: TASK_STATUSES }).notNull().default("todo"),
    priority: integer("priority").notNull().default(0),
    assigneeId: text("assignee_id"),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    /** Another task this one is a checklist item of. */
    parentTaskId: text("parent_task_id").references((): AnyPgColumn => tasks.id, { onDelete: "set null" }),
    /** The part of its project it's in. Always one of `projectId`'s. */
    sectionId: text("section_id").references(() => taskSections.id, { onDelete: "set null" }),
    /** Where people put it by hand, lowest first. */
    position: doublePrecision("position").notNull().default(0),
    dueOn: date("due_on", { mode: "string" }),
    /** `HH:MM` on the clock in `dueTz`. Null for any time that day. */
    dueTime: text("due_time"),
    dueTz: text("due_tz"),
    /** Canonical recurrence such as `weekly`, `weekdays` or `weekly:2`. */
    repeatRule: text("repeat_rule"),
    /** Original due date of the repeating series, kept when an occurrence is clamped. */
    repeatAnchor: date("repeat_anchor", { mode: "string" }),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    finishedAt: at("finished_at"),
    /** Only whoever made it sees it. It's then nobody else's to do, and so is everything inside it. */
    isPrivate: boolean("is_private").notNull().default(false),
  },
  (t) => [
    uniqueIndex("team_tasks_number_key").on(t.workspaceId, t.number),
    index("team_tasks_list_idx").on(t.workspaceId, t.status, t.assigneeId),
    index("team_tasks_due_idx").on(t.workspaceId, t.dueOn),
    index("team_tasks_parent_idx").on(t.workspaceId, t.parentTaskId),
    index("team_tasks_position_idx").on(t.workspaceId, t.position),
    index("team_tasks_section_idx").on(t.sectionId),
    searchable("team_tasks_title_search", t.title),
    searchable("team_tasks_body_search", t.body),
    check("team_tasks_status", sql`${t.status} IN ('backlog', 'todo', 'doing', 'done', 'cancelled')`),
    check("team_tasks_priority", sql`${t.priority} BETWEEN 0 AND 3`),
  ],
);

/** Words to sort tasks by, across projects. */
export const taskLabels = pgTable(
  "team_task_labels",
  { id: text("id").primaryKey(), workspaceId: workspace(), name: text("name").notNull(), createdBy: text("created_by").notNull(), createdAt: created() },
  (t) => [uniqueIndex("team_task_labels_name_key").on(t.workspaceId, sql`lower(${t.name})`)],
);
export type TaskLabelRow = typeof taskLabels.$inferSelect;

export const labelledTasks = pgTable(
  "team_labelled_tasks",
  { taskId: text("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }), labelId: text("label_id").notNull().references(() => taskLabels.id, { onDelete: "cascade" }) },
  (t) => [primaryKey({ columns: [t.taskId, t.labelId] }), index("team_labelled_tasks_label_idx").on(t.labelId)],
);

/**
 * When to tell someone about a task. With `before`, it goes to whoever has the task by then, and
 * moves with its due date. With `userId`, it's one person's own "remind me later", gone once given.
 */
export const taskReminders = pgTable(
  "team_task_reminders",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    taskId: text("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    userId: text("user_id"),
    /** Minutes before it's due. */
    before: integer("before"),
    /** Null while there's nothing to wait for: no due date, or the task is finished. */
    remindAt: at("remind_at"),
    /** Dealt with: it was given, or its time had gone before anyone could be told. */
    givenAt: at("given_at"),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("team_task_reminders_before_key").on(t.taskId, t.before).where(sql`${t.userId} IS NULL`),
    uniqueIndex("team_task_reminders_own_key").on(t.taskId, t.userId).where(sql`${t.userId} IS NOT NULL`),
    index("team_task_reminders_due_idx").on(t.remindAt).where(sql`${t.givenAt} IS NULL`),
    check("team_task_reminders_kind", sql`(${t.userId} IS NULL) = (${t.before} IS NOT NULL)`),
  ],
);
export type TaskReminderRow = typeof taskReminders.$inferSelect;

/** Time someone set aside for a task. Only they see it. */
export const taskFocus = pgTable(
  "team_task_focus",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    taskId: text("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    startedAt: at("started_at").notNull(),
    minutes: integer("minutes").notNull(),
    endedAt: at("ended_at"),
  },
  (t) => [index("team_task_focus_task_idx").on(t.taskId, t.userId, t.startedAt), uniqueIndex("team_task_focus_open_key").on(t.workspaceId, t.userId).where(sql`${t.endedAt} IS NULL`)],
);
export type TaskFocusRow = typeof taskFocus.$inferSelect;

/**
 * Private things shared with the people in a conversation, who can then read
 * them for as long as they're in it. Things everyone can see have none.
 */
export const shares = pgTable(
  "team_shares",
  {
    workspaceId: workspace(),
    kind: text("kind").notNull(),
    entityId: text("entity_id").notNull(),
    channelId: text("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
    sharedBy: text("shared_by").notNull(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.entityId, t.channelId] }), index("team_shares_channel_idx").on(t.channelId)],
);

/** Calls under way. One is held in a channel or event, and has its ID. */
export const calls = pgTable("team_calls", {
  id: text("id").primaryKey(),
  workspaceId: workspace(),
  kind: text("kind").notNull(),
  startedBy: text("started_by").notNull(),
  createdAt: created(),
  /** When someone was last known to be in it. */
  seenAt: at("seen_at").notNull().defaultNow(),
  /** Runs the call beside whoever started it: someone they chose, or who took over when neither was there. */
  hostId: text("host_id"),
  /** People wait until a host lets them in. */
  lobby: boolean("lobby").notNull().default(false),
  /** Nobody new gets in. */
  locked: boolean("locked").notNull().default(false),
});
export type CallRow = typeof calls.$inferSelect;

/** Who has come to a call, for as long as it lasts, and whether they may be in it. */
export const callPeople = pgTable(
  "team_call_people",
  { callId: text("call_id").notNull().references(() => calls.id, { onDelete: "cascade" }), userId: text("user_id").notNull(), state: text("state").$type<CallState>().notNull(), updatedAt: at("updated_at").notNull().defaultNow() },
  (t) => [primaryKey({ columns: [t.callId, t.userId] })],
);

/** A saved way of looking at tasks, shared with everyone. "Mine" in one means whoever is looking. */
export const taskViews = pgTable(
  "team_task_views",
  { id: text("id").primaryKey(), workspaceId: workspace(), name: text("name").notNull(), config: jsonb("config").$type<TaskView>().notNull(), createdBy: text("created_by").notNull(), createdAt: created() },
  (t) => [index("team_task_views_workspace_idx").on(t.workspaceId)],
);

/** Discussion on a record (a task, a note or a contact). */
export const comments = pgTable(
  "team_comments",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    kind: text("kind").notNull(),
    entityId: text("entity_id").notNull(),
    /** The comment this answers. That one never answers another. */
    parentId: text("parent_id").references((): AnyPgColumn => comments.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    /** The part of a note it's about. Kept here, so the note's own text says nothing of it. */
    anchor: jsonb("anchor").$type<NoteAnchor>(),
    createdAt: created(),
    editedAt: at("edited_at"),
    /** Its text is gone, but it keeps its place for as long as it has answers. */
    deletedAt: at("deleted_at"),
    resolvedAt: at("resolved_at"),
    resolvedBy: text("resolved_by"),
  },
  (t) => [index("team_comments_entity_idx").on(t.kind, t.entityId, t.createdAt), index("team_comments_parent_idx").on(t.parentId)],
);

/** What changed on a record, and who changed it. */
export const activity = pgTable(
  "team_activity",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    kind: text("kind").notNull(),
    entityId: text("entity_id").notNull(),
    at: at("at").notNull().defaultNow(),
    actorId: text("actor_id").notNull(),
    type: text("type").notNull(),
    detail: jsonb("detail").$type<{ from?: string | null; to?: string | null }>().notNull().default({}),
  },
  (t) => [index("team_activity_entity_idx").on(t.kind, t.entityId, t.at)],
);

/* ---- Notes ---- */

export const notes = pgTable(
  "team_notes",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    /** "note" or "canvas": both are documents people edit together, kept the same way. */
    type: text("type").notNull().default("note"),
    title: text("title").notNull(),
    /** An emoji shown before its title. */
    icon: text("icon"),
    /** What's across the top of its page: `tone:<name>`, or `file:<id>` for a picture. */
    cover: text("cover"),
    /** The document as text, kept in step with the updates, for reading and search. */
    text: text("text").notNull().default(""),
    /** Private notes are visible only to `createdBy`. */
    isPrivate: boolean("is_private").notNull().default(false),
    /** The note this is kept inside. Only says where it's shown: who can see it is its own affair. */
    parentId: text("parent_id").references((): AnyPgColumn => notes.id, { onDelete: "set null" }),
    /** For starting other notes from. */
    isTemplate: boolean("is_template").notNull().default(false),
    /** The latest update's number. */
    seq: integer("seq").notNull().default(0),
    ...trash,
    /** The note it went to the trash with, and comes back with. */
    deletedWith: text("deleted_with"),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("team_notes_workspace_idx").on(t.workspaceId, t.updatedAt), index("team_notes_parent_idx").on(t.parentId), index("team_notes_deleted_idx").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`), searchable("team_notes_title_search", t.title), searchable("team_notes_text_search", t.text)],
);

/** Pictures put on a canvas. Whoever can see the canvas can see them, so there's nothing here about who that is. */
export const canvasImages = pgTable(
  "team_canvas_images",
  {
    id: text("id").primaryKey(),
    canvasId: text("canvas_id").notNull().references(() => notes.id, { onDelete: "cascade" }),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    /** Since when it hasn't been on the canvas. It's kept a while, as taking it off can be undone. */
    unusedSince: at("unused_since").defaultNow(),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
  },
  (t) => [index("team_canvas_images_canvas_idx").on(t.canvasId), index("team_canvas_images_unused_idx").on(t.unusedSince).where(sql`${t.unusedSince} IS NOT NULL`)],
);

/** Yjs updates. Merging them in any order gives the same document, so people can edit at once or offline. */
export const noteUpdates = pgTable(
  "team_note_updates",
  { noteId: text("note_id").notNull().references(() => notes.id, { onDelete: "cascade" }), seq: integer("seq").notNull(), data: bytes("data").notNull() },
  (t) => [primaryKey({ columns: [t.noteId, t.seq] })],
);

export const noteVersions = pgTable(
  "team_note_versions",
  { id: text("id").primaryKey(), noteId: text("note_id").notNull().references(() => notes.id, { onDelete: "cascade" }), text: text("text").notNull(), savedAt: at("saved_at").notNull(), savedBy: text("saved_by").notNull(), createdAt: created() },
  (t) => [index("team_note_versions_note_idx").on(t.noteId, t.savedAt)],
);

/* ---- Chat ---- */

export const channels = pgTable(
  "team_channels",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    type: text("type", { enum: ["public", "private", "dm"] }).notNull(),
    /** Empty for direct messages, which are named after the people in them. */
    name: text("name").notNull().default(""),
    topic: text("topic").notNull().default(""),
    /** Sorted member IDs, so the same people always share one conversation. */
    dmKey: text("dm_key"),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    /** Set once it's archived: it can be read, but nothing new is said in it. */
    archivedAt: at("archived_at"),
    archivedBy: text("archived_by"),
  },
  (t) => [
    uniqueIndex("team_channels_name_key").on(t.workspaceId, t.name).where(sql`${t.type} <> 'dm'`),
    uniqueIndex("team_channels_dm_key").on(t.workspaceId, t.dmKey),
    check("team_channels_dm", sql`(${t.type} = 'dm') = (${t.dmKey} IS NOT NULL)`),
  ],
);

export const channelMembers = pgTable(
  "team_channel_members",
  { channelId: text("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }), userId: text("user_id").notNull(), lastReadAt: at("last_read_at").notNull().defaultNow(), joinedAt: at("joined_at").notNull().defaultNow() },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] }), index("team_channel_members_user_idx").on(t.userId)],
);

export const messages = pgTable(
  "team_messages",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    channelId: text("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
    /** Set on replies. Replies to replies join the same thread. */
    parentId: text("parent_id").references((): AnyPgColumn => messages.id, { onDelete: "cascade" }),
    /** Someone in the workspace, or a guest, whose name is kept here too. */
    authorId: text("author_id").notNull(),
    guestName: text("guest_name"),
    body: text("body").notNull(),
    createdAt: created(),
    editedAt: at("edited_at"),
    /** Whether previews of the links in it are shown. */
    previews: boolean("previews").notNull().default(true),
    /** Deleted messages keep their place in the thread, with the text erased. */
    deletedAt: at("deleted_at"),
  },
  (t) => [index("team_messages_channel_idx").on(t.channelId, t.createdAt), index("team_messages_parent_idx").on(t.parentId, t.createdAt), index("team_messages_recent_idx").on(t.workspaceId, t.createdAt), searchable("team_messages_search", t.body)],
);

export const reactions = pgTable(
  "team_reactions",
  { messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }), userId: text("user_id").notNull(), emoji: text("emoji").notNull(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
);

/** Messages kept at hand for everyone who can see the channel. */
export const messagePins = pgTable(
  "team_message_pins",
  {
    messageId: text("message_id").primaryKey().references(() => messages.id, { onDelete: "cascade" }),
    channelId: text("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
    pinnedBy: text("pinned_by").notNull(),
    createdAt: created(),
  },
  (t) => [index("team_message_pins_channel_idx").on(t.channelId, t.createdAt)],
);

/** Messages someone keeps for themselves. Nobody else sees that they did. */
export const savedMessages = pgTable(
  "team_saved_messages",
  { userId: text("user_id").notNull(), messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }), workspaceId: workspace(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.userId, t.messageId] }), index("team_saved_messages_list_idx").on(t.workspaceId, t.userId, t.createdAt)],
);

/** When someone wants to be reminded of a message. One each, gone once it's given. */
export const messageReminders = pgTable(
  "team_message_reminders",
  { userId: text("user_id").notNull(), messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }), workspaceId: workspace(), remindAt: at("remind_at").notNull(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.userId, t.messageId] }), index("team_message_reminders_due_idx").on(t.remindAt)],
);

/** Whether someone hears of replies in a thread, where they've said so. Without a row, those who've written in it do. */
export const threadFollows = pgTable(
  "team_thread_follows",
  { userId: text("user_id").notNull(), messageId: text("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }), following: boolean("following").notNull(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.userId, t.messageId] }), index("team_thread_follows_message_idx").on(t.messageId)],
);

/** What pages linked to in chat say they are. Without a title there was nothing to show, which is kept so as not to ask again at once. */
export const linkPreviews = pgTable(
  "team_link_previews",
  { workspaceId: workspace(), url: text("url").notNull(), title: text("title"), description: text("description").notNull().default(""), site: text("site").notNull().default(""), fetchedAt: at("fetched_at").notNull() },
  (t) => [primaryKey({ columns: [t.workspaceId, t.url] })],
);

/** When someone last had the app on their screen. Written again every little while for as long as they do. */
export const presence = pgTable(
  "team_presence",
  { workspaceId: workspace(), userId: text("user_id").notNull(), seenAt: at("seen_at").notNull() },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** Messages waiting for their time. Only whoever wrote one sees it. Sending it deletes the row in the same transaction, so it's sent once. */
export const scheduledMessages = pgTable(
  "team_scheduled_messages",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    channelId: text("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
    parentId: text("parent_id").references(() => messages.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    sendAt: at("send_at").notNull(),
    /** Why it couldn't be sent. It isn't tried again until its author changes it. */
    problem: text("problem"),
    createdAt: created(),
  },
  (t) => [index("team_scheduled_messages_author_idx").on(t.workspaceId, t.authorId, t.sendAt), index("team_scheduled_messages_due_idx").on(t.sendAt).where(sql`${t.problem} IS NULL`)],
);
export type ScheduledMessageRow = typeof scheduledMessages.$inferSelect;

/**
 * People from outside who can read and write in one channel, and nothing else. They aren't
 * members, and never have a session: see guests.ts.
 */
export const guests = pgTable(
  "team_guests",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    channelId: text("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** SHA-256 of the link's token, until it's used, and of what's in their browser from then on. */
    inviteHash: text("invite_hash"),
    sessionHash: text("session_hash"),
    /** They see what's been said since then. Null for all of it. */
    since: at("since"),
    invitedBy: text("invited_by").notNull(),
    createdAt: created(),
    joinedAt: at("joined_at"),
    lastSeenAt: at("last_seen_at"),
    expiresAt: at("expires_at").notNull(),
  },
  (t) => [index("team_guests_channel_idx").on(t.channelId), uniqueIndex("team_guests_invite_key").on(t.inviteHash)],
);

/* ---- GitHub ---- */

export const github = pgTable("team_github", {
  workspaceId: workspace().primaryKey(),
  enabled: boolean("enabled").notNull(),
  /** Sealed. Without one, only public repositories can be read, and not often. */
  secret: text("secret"),
  completeOnMerge: boolean("complete_on_merge").notNull().default(false),
  /** What GitHub said when it last turned us away. */
  lastError: text("last_error"),
  /** GitHub asked us to wait until then. */
  heldUntil: at("held_until"),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

/** Pull requests people here have linked to, as they last were. What links to them is in `links`. */
export const pulls = pgTable(
  "team_pulls",
  {
    workspaceId: workspace(),
    /** `owner/repo/number`, in lower case. */
    id: text("id").notNull(),
    title: text("title"),
    author: text("author"),
    state: text("state").$type<PullState>().notNull().default("unknown"),
    checks: text("checks").$type<PullChecks>().notNull().default("none"),
    checkedAt: at("checked_at"),
    nextAt: at("next_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.id] }), index("team_pulls_next_idx").on(t.nextAt)],
);

/* ---- Files ---- */

export const folders = pgTable(
  "team_folders",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    parentId: text("parent_id").references((): AnyPgColumn => folders.id),
    name: text("name").notNull(),
    /** Null when everyone in the workspace can see it; otherwise only this person can. The same for everything inside. */
    ownerId: text("owner_id"),
    ...trash,
    /** The folder it went to the trash with, and comes back with. The same on files. */
    deletedWith: text("deleted_with"),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
  },
  (t) => [index("team_folders_deleted_idx").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`), index("team_folders_parent_idx").on(t.workspaceId, t.parentId)],
);

export const files = pgTable(
  "team_files",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    /** Null at the top level. */
    folderId: text("folder_id").references(() => folders.id),
    /** As on folders. */
    ownerId: text("owner_id"),
    /** Added in a private channel or direct message: only the people in it can see the file. */
    channelId: text("channel_id").references(() => channels.id),
    /** Added in this note while everyone could see it. Making the note private takes the file with it. */
    noteId: text("note_id").references((): AnyPgColumn => notes.id, { onDelete: "set null" }),
    /** Added in this task, private or not. It stays seen by whoever sees the task, until it's put somewhere else. */
    taskId: text("task_id").references((): AnyPgColumn => tasks.id, { onDelete: "set null" }),
    /** Added in an event of this team calendar: only the people in it can see the file. */
    teamCalendarId: text("team_calendar_id").references((): AnyPgColumn => teamCalendars.id),
    name: text("name").notNull(),
    /** Of the newest version, as its content shows, not as its name or sender claims. */
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    version: integer("version").notNull().default(1),
    /** The version whose words can be searched, or that turned out to have none. The worker catches up. */
    readVersion: integer("read_version"),
    ...trash,
    deletedWith: text("deleted_with"),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("team_files_deleted_idx").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`), index("team_files_unread_idx").on(t.updatedAt).where(sql`${t.readVersion} IS DISTINCT FROM ${t.version}`), index("team_files_folder_idx").on(t.workspaceId, t.folderId), index("team_files_channel_idx").on(t.channelId), index("team_files_note_idx").on(t.noteId), index("team_files_task_idx").on(t.taskId), searchable("team_files_name_search", t.name), check("team_files_place", sql`${t.channelId} IS NULL OR (${t.folderId} IS NULL AND ${t.ownerId} IS NULL)`), check("team_files_calendar", sql`${t.teamCalendarId} IS NULL OR (${t.folderId} IS NULL AND ${t.ownerId} IS NULL AND ${t.channelId} IS NULL)`)],
);

/** The words in a file's newest version, for searching. Always joined to its file, which says who may see it. */
export const fileTexts = pgTable("team_file_texts", { fileId: text("file_id").primaryKey().references(() => files.id, { onDelete: "cascade" }), text: text("text").notNull() }, (t) => [searchable("team_file_texts_search", t.text)]);

/** When someone last opened or added a file. Only they see it. */
export const fileOpens = pgTable(
  "team_file_opens",
  { workspaceId: workspace(), userId: text("user_id").notNull(), fileId: text("file_id").notNull().references(() => files.id, { onDelete: "cascade" }), openedAt: at("opened_at").notNull().defaultNow() },
  (t) => [primaryKey({ columns: [t.userId, t.fileId] }), index("team_file_opens_recent_idx").on(t.workspaceId, t.userId, t.openedAt)],
);

/** Every version kept, the newest included. Each counts towards storage. */
export const fileVersions = pgTable(
  "team_file_versions",
  {
    fileId: text("file_id").notNull().references(() => files.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.number] })],
);

/** Content of deleted files that's still to be removed from storage, and stop counting. */
export const fileLeftovers = pgTable("team_file_leftovers", {
  storageKey: text("storage_key").primaryKey(),
  workspaceId: workspace(),
  size: integer("size").notNull(),
  createdAt: created(),
});

/* ---- Mail ---- */

export interface MailServer {
  host: string;
  port: number;
  /** TLS from the first byte; otherwise STARTTLS is required. */
  secure: boolean;
}
export type OAuthProviderId = "google" | "microsoft";
export interface MailboxConfig {
  user: string;
  /** Signed in at this provider, instead of with a password. */
  oauth?: OAuthProviderId | undefined;
  imap: MailServer;
  smtp: MailServer;
}
export interface MailAddress {
  name: string;
  address: string;
}

export const mailboxes = pgTable(
  "team_mailboxes",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    name: text("name").notNull(),
    address: text("address").notNull(),
    /** Null for a shared mailbox the whole workspace works from; otherwise only this person sees it. */
    ownerId: text("owner_id"),
    /** `local` mailboxes only reach other mailboxes on this platform. */
    transport: text("transport", { enum: ["local", "imap"] }).notNull(),
    config: jsonb("config").$type<MailboxConfig>(),
    /** The password or refresh token, encrypted with MAIL_SECRET. */
    secret: text("secret"),
    /** A short-lived access token, encrypted the same way, for accounts signed in at their provider. */
    accessSecret: text("access_secret"),
    accessExpiresAt: at("access_expires_at"),
    /** Set when the provider stops honouring the sign-in, until someone connects it again. */
    signedOutAt: at("signed_out_at"),
    uidValidity: text("uid_validity"),
    lastUid: integer("last_uid").notNull().default(0),
    lastSyncAt: at("last_sync_at"),
    lastError: text("last_error"),
    /** Whether this is kept in step with the account: reading, flagging, archiving and deleting, both ways. */
    writesBack: boolean("writes_back").notNull().default(false),
    /** Whether we know how things were in the account, and so can tell what changes there. */
    settled: boolean("settled").notNull().default(false),
    /** Failed checks in a row. The worker waits longer after each, so it doesn't get the account locked. */
    failures: integer("failures").notNull().default(0),
    nextSyncAt: at("next_sync_at"),
    /** Being checked now, until then at the latest. */
    heldUntil: at("held_until"),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    /** Plain-text signature added to mail written from this mailbox, when the writer keeps it on. */
    signature: text("signature"),
  },
  (t) => [
    uniqueIndex("team_mailboxes_address_key").on(t.workspaceId, t.address, t.ownerId).where(sql`${t.ownerId} IS NOT NULL`),
    uniqueIndex("team_mailboxes_shared_key").on(t.workspaceId, t.address).where(sql`${t.ownerId} IS NULL`),
    check("team_mailboxes_config", sql`${t.transport} = 'local' OR (${t.config} IS NOT NULL AND ${t.secret} IS NOT NULL)`),
  ],
);

/** `restored`: it was taken out of the trash. */
export type AccountChangeKind = "seen" | "flagged" | "place" | "restored";

export const mailThreads = pgTable(
  "team_mail_threads",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    snippet: text("snippet").notNull().default(""),
    lastAt: at("last_at").notNull(),
    unread: boolean("unread").notNull().default(true),
    archivedAt: at("archived_at"),
    flagged: boolean("flagged").notNull().default(false),
    trashedAt: at("trashed_at"),
    /** Out of the inbox until then, unless an answer comes sooner. */
    snoozedUntil: at("snoozed_until"),
    snoozedBy: text("snoozed_by"),
    /** When it last came back from that, which puts it at the top of the inbox. */
    wokeAt: at("woke_at"),
    assigneeId: text("assignee_id"),
    /** Since then, answers stay wherever the conversation is, and nobody is told of them. */
    mutedAt: at("muted_at"),
    /** What has changed here and still has to in the account. It's made as the thread is by then. */
    changes: text("changes").array().$type<AccountChangeKind[]>().notNull().default(sql`'{}'::text[]`),
    /** Goes up with each change, so one made during an update isn't taken for done. */
    changesRev: integer("changes_rev").notNull().default(0),
    /** When to try them next. Null when there are none, or it was given up. */
    changesAt: at("changes_at"),
    changesTries: integer("changes_tries").notNull().default(0),
    changesError: text("changes_error"),
    /** When the last ones were made there. */
    changesDoneAt: at("changes_done_at"),
    /** When to remind the sender if nobody has answered. Null when there's nothing to remind about. */
    remindIfNoReplyAt: at("remind_if_no_reply_at"),
    /** When that reminder was set, so a reply can be told from the message it was set for. */
    remindIfNoReplySetAt: at("remind_if_no_reply_set_at"),
  },
  (t) => [
    index("team_mail_threads_changes_idx").on(t.changesAt).where(sql`${t.changesAt} IS NOT NULL`),
    index("team_mail_threads_snoozed_idx").on(t.snoozedUntil).where(sql`${t.snoozedUntil} IS NOT NULL`),
    index("team_mail_threads_followup_idx").on(t.remindIfNoReplyAt).where(sql`${t.remindIfNoReplyAt} IS NOT NULL`),
    index("team_mail_threads_stuck_idx").on(t.mailboxId).where(sql`${t.changesError} IS NOT NULL`),
    index("team_mail_threads_list_idx").on(t.mailboxId, t.lastAt), index("team_mail_threads_assignee_idx").on(t.workspaceId, t.assigneeId), index("team_mail_threads_recent_idx").on(t.workspaceId, t.lastAt), searchable("team_mail_threads_search", t.subject),
  ],
);

export const MAIL_STATES = ["received", "queued", "sending", "sent", "failed"] as const;

/** A sender's name and address, as search looks through them. */
export const senderText = (from: AnyPgColumn): SQL => sql`(coalesce(${from} ->> 'name', '') || ' ' || coalesce(${from} ->> 'address', ''))`;

/**
 * Everyone a message is from or to, as `["ada@acme.org", "bob@bolt.org"]`. The quotation marks
 * are what tell a whole address, or a whole domain, from part of a longer one.
 */
export const peopleText = (m: { from: AnyPgColumn; to: AnyPgColumn; cc: AnyPgColumn }): SQL => sql`(jsonb_path_query_array(${m.from} || ${m.to} || ${m.cc}, '$[*].address')::text)`;

export const mailMessages = pgTable(
  "team_mail_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull().references(() => mailThreads.id, { onDelete: "cascade" }),
    mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
    /** The Message-ID header, with angle brackets. */
    messageId: text("message_id").notNull(),
    references: jsonb("refs").$type<string[]>().notNull().default([]),
    from: jsonb("sender").$type<MailAddress>().notNull(),
    to: jsonb("recipients").$type<MailAddress[]>().notNull().default([]),
    cc: jsonb("cc").$type<MailAddress[]>().notNull().default([]),
    /** Only on mail sent from here, and only for people who work from the mailbox. It never goes out in a header. */
    bcc: jsonb("bcc").$type<MailAddress[]>().notNull().default([]),
    /** Where the sender asked for answers to go. Empty when that's the sender. */
    replyTo: jsonb("reply_to").$type<MailAddress[]>().notNull().default([]),
    subject: text("subject").notNull().default(""),
    /** Always plain text: HTML mail is converted, so no remote images or trackers ever load. */
    text: text("text").notNull().default(""),
    sentAt: at("sent_at").notNull(),
    state: text("state", { enum: MAIL_STATES }).notNull(),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: at("next_attempt_at"),
    /** When a scheduled message should go out. Null for one to send straight away. */
    sendAt: at("send_at"),
    /** The member who wrote it, for outgoing mail. */
    authorId: text("author_id"),
    /** An invitation sent along with it. */
    calendar: jsonb("calendar").$type<{ method: "REQUEST" | "CANCEL"; ics: string }>(),
    /** Where it was in the account when that last counted here, and how. Null until it's been seen there. */
    therePlace: text("there_place", { enum: ["inbox", "archive", "trash", "away"] }),
    thereSeen: boolean("there_seen"),
    thereFlagged: boolean("there_flagged"),
  },
  (t) => [
    uniqueIndex("team_mail_messages_id_key").on(t.mailboxId, t.messageId),
    index("team_mail_messages_thread_idx").on(t.threadId, t.sentAt),
    index("team_mail_messages_sender_idx").on(sql`lower(${t.from} ->> 'address')`),
    index("team_mail_messages_recent_idx").on(t.sentAt),
    searchable("team_mail_messages_text_search", t.text),
    searchable("team_mail_messages_sender_search", senderText(t.from)),
    searchable("team_mail_messages_people_search", peopleText(t)),
    index("team_mail_messages_outbox_idx").on(t.nextAttemptAt).where(sql`${t.state} IN ('queued', 'sending')`),
    index("team_mail_messages_send_idx").on(t.sendAt).where(sql`${t.sendAt} IS NOT NULL`),
  ],
);

/** Received mail as its sender laid it out, exactly as it came. Never shown without `cleanHtml`. */
export const mailOriginals = pgTable("team_mail_originals", {
  messageId: text("message_id").primaryKey().references(() => mailMessages.id, { onDelete: "cascade" }),
  html: text("html").notNull(),
  rich: boolean("rich").notNull(),
  remote: boolean("remote").notNull(),
});

/** Labels for conversations. A person's own are for their own mailboxes, the workspace's for shared ones. */
export const mailLabels = pgTable(
  "team_mail_labels",
  { id: text("id").primaryKey(), workspaceId: workspace(), ownerId: text("owner_id"), name: text("name").notNull(), createdBy: text("created_by").notNull(), createdAt: created() },
  (t) => [
    uniqueIndex("team_mail_labels_own_key").on(t.workspaceId, t.ownerId, sql`lower(${t.name})`).where(sql`${t.ownerId} IS NOT NULL`),
    uniqueIndex("team_mail_labels_shared_key").on(t.workspaceId, sql`lower(${t.name})`).where(sql`${t.ownerId} IS NULL`),
  ],
);

/** Reusable pieces of mail to paste into what's being written. Personal, or shared with the whole workspace. */
export const mailSnippets = pgTable(
  "team_mail_snippets",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    /** Who made it. Shared ones stay with the workspace. */
    ownerId: text("owner_id").notNull(),
    shared: boolean("shared").notNull().default(false),
    title: text("title").notNull(),
    /** A short word to find it by. */
    shortcut: text("shortcut").notNull().default(""),
    /** A subject filled in on new mail, if any. */
    subject: text("subject").notNull().default(""),
    body: text("body").notNull().default(""),
    createdAt: created(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("team_mail_snippets_workspace_idx").on(t.workspaceId), index("team_mail_snippets_owner_idx").on(t.workspaceId, t.ownerId)],
);

export const mailThreadLabels = pgTable(
  "team_mail_thread_labels",
  {
    threadId: text("thread_id").notNull().references(() => mailThreads.id, { onDelete: "cascade" }),
    labelId: text("label_id").notNull().references(() => mailLabels.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.threadId, t.labelId] }), index("team_mail_thread_labels_label_idx").on(t.labelId)],
);

/** What happens by itself to mail that arrives. Whoever made one can use the mailboxes it's for. */
export const mailRules = pgTable(
  "team_mail_rules",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    /** Who made or last changed it. */
    ownerId: text("owner_id").notNull(),
    /** Null for every mailbox of the owner's own. */
    mailboxId: text("mailbox_id").references(() => mailboxes.id, { onDelete: "cascade" }),
    from: text("from").notNull().default(""),
    subject: text("subject").notNull().default(""),
    // Without its label a rule would be for more mail than was meant, so it goes too.
    labelId: text("label_id").references(() => mailLabels.id, { onDelete: "cascade" }),
    archive: boolean("archive").notNull().default(false),
    read: boolean("read").notNull().default(false),
    addLabelId: text("add_label_id").references(() => mailLabels.id, { onDelete: "cascade" }),
    assigneeId: text("assignee_id"),
    snooze: text("snooze"),
    block: boolean("block").notNull().default(false),
    /** Where "tomorrow morning" is. */
    tz: text("tz").notNull().default("UTC"),
    createdAt: created(),
  },
  (t) => [index("team_mail_rules_owner_idx").on(t.workspaceId, t.ownerId), index("team_mail_rules_box_idx").on(t.mailboxId)],
);

/** Searches someone keeps. Only they see them. */
export const mailSearches = pgTable(
  "team_mail_searches",
  { id: text("id").primaryKey(), workspaceId: workspace(), ownerId: text("owner_id").notNull(), name: text("name").notNull(), q: text("q").notNull(), view: text("view").notNull().default("all"), mailboxId: text("mailbox_id").references(() => mailboxes.id, { onDelete: "cascade" }), createdAt: created() },
  (t) => [index("team_mail_searches_owner_idx").on(t.workspaceId, t.ownerId)],
);

export const MAIL_PLACES = ["inbox", "archive", "trash", "sent"] as const;

/** The folders of accounts we keep in step with, as they were when last looked at. */
export const mailFolders = pgTable(
  "team_mail_folders",
  {
    mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
    place: text("place", { enum: MAIL_PLACES }).notNull(),
    path: text("path").notNull(),
    uidValidity: text("uid_validity").notNull(),
    firstUid: bigint("first_uid", { mode: "number" }).notNull(),
    key: text("key"),
    modseq: text("modseq"),
  },
  (t) => [primaryKey({ columns: [t.mailboxId, t.place] })],
);

/** The messages in those folders. */
export const mailCopies = pgTable(
  "team_mail_copies",
  {
    mailboxId: text("mailbox_id").notNull(),
    place: text("place", { enum: MAIL_PLACES }).notNull(),
    uid: bigint("uid", { mode: "number" }).notNull(),
    messageId: text("message_id"),
    seen: boolean("seen").notNull(),
    flagged: boolean("flagged").notNull(),
    arrivedAt: at("arrived_at").notNull(),
    /** Not to be brought in here: it was, or it's a draft. */
    passed: boolean("passed").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.mailboxId, t.place, t.uid] }),
    foreignKey({ columns: [t.mailboxId, t.place], foreignColumns: [mailFolders.mailboxId, mailFolders.place], name: "team_mail_copies_folder_fk" }).onDelete("cascade"),
    index("team_mail_copies_message_idx").on(t.mailboxId, t.messageId),
  ],
);

/** Mail someone has started writing. Only they see it, in a shared mailbox too. */
export const mailDrafts = pgTable(
  "team_mail_drafts",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    mailboxId: text("mailbox_id").notNull().references(() => mailboxes.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull(),
    /** Answering this thread. */
    threadId: text("thread_id").references(() => mailThreads.id, { onDelete: "cascade" }),
    /** Forwarding this message. */
    forwardOf: text("forward_of").references(() => mailMessages.id, { onDelete: "set null" }),
    /** As typed so far, so they needn't be addresses yet. */
    to: text("recipients").notNull().default(""),
    cc: text("cc").notNull().default(""),
    bcc: text("bcc").notNull().default(""),
    subject: text("subject").notNull().default(""),
    text: text("text").notNull().default(""),
    /** Which open form saved it last, so an older one can't overwrite what a newer one wrote. */
    rev: text("rev").notNull(),
    updatedAt: at("updated_at").notNull(),
  },
  (t) => [
    index("team_mail_drafts_list_idx").on(t.workspaceId, t.authorId, t.updatedAt),
    uniqueIndex("team_mail_drafts_reply_key").on(t.threadId, t.authorId).where(sql`${t.threadId} IS NOT NULL`),
    uniqueIndex("team_mail_drafts_forward_key").on(t.forwardOf, t.authorId).where(sql`${t.forwardOf} IS NOT NULL`),
  ],
);

export const mailAttachments = pgTable(
  "team_mail_attachments",
  {
    id: text("id").primaryKey(),
    /** Null while someone is still writing the message it's for. */
    messageId: text("message_id").references(() => mailMessages.id, { onDelete: "cascade" }),
    /** The draft it's on. Files on no message and no draft are cleared up after a while. */
    draftId: text("draft_id").references(() => mailDrafts.id, { onDelete: "set null" }),
    /** Who added it to a message they're writing. Null for files that arrived. */
    uploadedBy: text("uploaded_by"),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    storageKey: text("storage_key").notNull(),
    /** What the message calls it, when it's an image shown inside it. */
    contentId: text("content_id"),
    createdAt: created(),
  },
  (t) => [
    index("team_mail_attachments_message_idx").on(t.messageId),
    index("team_mail_attachments_draft_idx").on(t.draftId).where(sql`${t.draftId} IS NOT NULL`),
    index("team_mail_attachments_unsent_idx").on(t.createdAt).where(sql`${t.messageId} IS NULL`),
    check("team_mail_attachments_owner", sql`${t.messageId} IS NOT NULL OR ${t.uploadedBy} IS NOT NULL`),
  ],
);

/* ---- Contacts and calendar ---- */

/** What contacts and companies have alike. */
const crm = () => ({
  tags: text("tags").array().notNull().default([]),
  /** Values of the team's own fields, by their ID. */
  custom: jsonb("custom").$type<CrmData>().notNull().default({}),
  /** The day to get in touch again, and that day at 09:00 on the clock of whoever chose it. */
  followUpOn: date("follow_up_on", { mode: "string" }),
  followUpAt: at("follow_up_at"),
  followUpBy: text("follow_up_by"),
  /** Someone has been told, so nobody is told again. */
  followUpGivenAt: at("follow_up_given_at"),
});

export const contacts = pgTable(
  "team_contacts",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    name: text("name").notNull(),
    /** Lowercase. Mail to and from this address shows on the contact. */
    email: text("email"),
    /** Any others, lowercase too. Mail with those shows as well. */
    otherEmails: text("other_emails").array().notNull().default([]),
    phone: text("phone").notNull().default(""),
    otherPhones: text("other_phones").array().notNull().default([]),
    website: text("website").notNull().default(""),
    /** Web addresses of their pages elsewhere. */
    social: text("social").array().notNull().default([]),
    /** Everything else a search finds them by: other addresses, phone numbers and tags. */
    search: text("search").notNull().default(""),
    company: text("company").notNull().default(""),
    role: text("role").notNull().default(""),
    stage: text("stage", { enum: CONTACT_STAGES }).notNull().default("lead"),
    ownerId: text("owner_id"),
    about: text("about").notNull().default(""),
    ...crm(),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("team_contacts_email_key").on(t.workspaceId, t.email), searchable("team_contacts_name_search", t.name), searchable("team_contacts_email_search", t.email), searchable("team_contacts_company_search", t.company), searchable("team_contacts_search", t.search), index("team_contacts_other_emails_idx").using("gin", t.otherEmails), index("team_contacts_follow_up_idx").on(t.followUpAt).where(sql`${t.followUpGivenAt} IS NULL`), check("team_contacts_stage", sql`${t.stage} IN ('lead', 'talking', 'active', 'past')`)],
);

/** An organisation, and everyone whose address is at its domain. Contacts aren't joined to one: it's worked out. */
export const companies = pgTable(
  "team_companies",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    name: text("name").notNull(),
    /** Lowercase, such as `acme.org`. */
    domain: text("domain"),
    stage: text("stage", { enum: CONTACT_STAGES }).notNull().default("lead"),
    ownerId: text("owner_id"),
    about: text("about").notNull().default(""),
    ...crm(),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("team_companies_domain_key").on(t.workspaceId, t.domain), searchable("team_companies_name_search", t.name), searchable("team_companies_domain_search", t.domain), index("team_companies_follow_up_idx").on(t.followUpAt).where(sql`${t.followUpGivenAt} IS NULL`), check("team_companies_stage", sql`${t.stage} IN ('lead', 'talking', 'active', 'past')`)],
);

/** Fields a team gave its contacts or companies, in the order they're shown. */
export const crmFields = pgTable(
  "team_crm_fields",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    kind: text("kind").$type<CrmKind>().notNull(),
    name: text("name").notNull(),
    type: text("type").$type<CrmFieldType>().notNull(),
    options: jsonb("options").$type<string[]>().notNull().default([]),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
  },
  (t) => [uniqueIndex("team_crm_fields_name_key").on(t.workspaceId, t.kind, sql`lower(${t.name})`), check("team_crm_fields_kind", sql`${t.kind} IN ('contact', 'company')`)],
);
export type CrmFieldRow = typeof crmFields.$inferSelect;

/** Saved ways of looking at contacts or companies, shared by everyone. */
export const crmViews = pgTable(
  "team_crm_views",
  { id: text("id").primaryKey(), workspaceId: workspace(), kind: text("kind").$type<CrmKind>().notNull(), name: text("name").notNull(), config: jsonb("config").$type<CrmView>().notNull(), createdBy: text("created_by").notNull(), createdAt: created() },
  (t) => [index("team_crm_views_workspace_idx").on(t.workspaceId, t.kind), check("team_crm_views_kind", sql`${t.kind} IN ('contact', 'company')`)],
);
export type CrmViewRow = typeof crmViews.$inferSelect;

/** Contacts that were merged into another. Texts that mention the old one, and its address, still lead somewhere. */
export const mergedContacts = pgTable(
  "team_merged_contacts",
  { id: text("id").primaryKey(), workspaceId: workspace(), intoId: text("into_id").notNull().references(() => contacts.id, { onDelete: "cascade" }), mergedBy: text("merged_by").notNull(), createdAt: created() },
  (t) => [index("team_merged_contacts_into_idx").on(t.intoId)],
);

/** What another calendar says about an event. Times are ISO strings; an all-day event goes from midnight to midnight UTC. */
export interface EventFields {
  title: string;
  body: string;
  location: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
}
export interface RemoteEvent extends EventFields {
  /** Can't be changed from here at all: someone else's meeting, say. */
  locked: boolean;
  /** Changing the details from here would lose something, such as the link to join. */
  keepBody: boolean;
  /** It doesn't take its owner's time: it's shown as free there, or they've declined it. */
  free?: boolean | undefined;
  /** Its owner's own answer, when someone else invited them. */
  answer?: GuestStatus | undefined;
  /** Everyone else invited there. */
  guests?: { email: string; name: string; status: GuestStatus }[] | undefined;
  /** What that calendar calls the repeating event it's a time of. */
  series?: string | undefined;
  /** Its page in that calendar. */
  url: string | null;
  /** Google's name for this version, so a change made there meanwhile isn't overwritten. */
  etag?: string | undefined;
}
/** A change on its way to another calendar, kept until we know it arrived. */
export interface SentEvent {
  rev: number;
  fields: Partial<EventFields>;
}

/** Someone's calendar elsewhere, kept in step with events here. Always personal. */
export const calendars = pgTable(
  "team_calendars",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    ownerId: text("owner_id").notNull(),
    provider: text("provider").$type<OAuthProviderId>().notNull(),
    address: text("address").notNull(),
    /** For another calendar in an account: the account's main one, which holds the sign-in. */
    accountId: text("account_id").references((): AnyPgColumn => calendars.id, { onDelete: "cascade" }),
    /** What the provider calls it, and what its owner does. Empty for an account's main one. */
    remoteId: text("remote_id").notNull().default(""),
    title: text("title").notNull().default(""),
    /** Events in it can't be changed from here. */
    readOnly: boolean("read_only").notNull().default(false),
    /** One of CALENDAR_COLOURS. */
    colour: text("colour").$type<CalendarColour>().notNull().default("grey"),
    /** Whether its owner sees it in their calendar here. */
    shown: boolean("shown").notNull().default(true),
    /** Whether what's in it takes their time. */
    busy: boolean("busy").notNull().default(true),
    /** Whether what people book with them is copied to it. */
    takesBookings: boolean("takes_bookings").notNull().default(false),
    /** The refresh token and a short-lived access token, encrypted with MAIL_SECRET. */
    secret: text("secret").notNull(),
    accessSecret: text("access_secret"),
    accessExpiresAt: at("access_expires_at"),
    /** Set when the provider stops honouring the sign-in, until its owner connects it again. */
    signedOutAt: at("signed_out_at"),
    /** Where the provider says to carry on from. Null to read everything again. */
    cursor: text("cursor"),
    /** Events up to here are read. It moves on when everything is read again. */
    windowEnd: at("window_end"),
    lastSyncAt: at("last_sync_at"),
    lastError: text("last_error"),
    failures: integer("failures").notNull().default(0),
    nextSyncAt: at("next_sync_at"),
    /** Being synced now, until then at the latest. */
    heldUntil: at("held_until"),
    createdAt: created(),
  },
  (t) => [uniqueIndex("team_calendars_address_key").on(t.workspaceId, t.ownerId, t.provider, t.address, t.remoteId)],
);

/** Bookings copied to a host's connected calendar. One way: the booking here is what counts. */
export const eventCopies = pgTable(
  "team_event_copies",
  {
    /** Kept when the event goes, until the copy has gone too. */
    eventId: text("event_id").notNull(),
    calendarId: text("calendar_id").notNull().references(() => calendars.id, { onDelete: "cascade" }),
    externalId: text("external_id"),
    /** What was sent last. */
    fields: jsonb("fields").$type<EventFields>().notNull(),
    /** Its owner deleted it there, or it was refused. It isn't sent again. */
    gone: boolean("gone").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.calendarId] }), index("team_event_copies_calendar_idx").on(t.calendarId, t.externalId)],
);

/** Events deleted here that still have to be deleted in the calendar they came from. */
export const calendarDeletions = pgTable(
  "team_calendar_deletions",
  {
    eventId: text("event_id").primaryKey(),
    calendarId: text("calendar_id").notNull().references(() => calendars.id, { onDelete: "cascade" }),
    /** Null if it was still on its way there. */
    externalId: text("external_id"),
  },
  (t) => [index("team_calendar_deletions_calendar_idx").on(t.calendarId)],
);

/** A calendar some of the team share. Only the people in it see its events. */
export const teamCalendars = pgTable(
  "team_team_calendars",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    name: text("name").notNull(),
    colour: text("colour").$type<CalendarColour>().notNull(),
    /** For everyone in the workspace, whoever that is at the time. `members` is empty then. */
    everyone: boolean("everyone").notNull().default(false),
    members: jsonb("members").$type<string[]>().notNull().default([]),
    /** Who has its events out of their own view. */
    hiddenBy: jsonb("hidden_by").$type<string[]>().notNull().default([]),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
  },
  (t) => [index("team_team_calendars_workspace_idx").on(t.workspaceId)],
);

/** What someone's new events can start from. Only they see it. */
export const eventTemplates = pgTable(
  "team_event_templates",
  { id: text("id").primaryKey(), workspaceId: workspace(), ownerId: text("owner_id").notNull(), name: text("name").notNull(), event: jsonb("event").$type<EventTemplate>().notNull(), createdAt: created() },
  (t) => [index("team_event_templates_owner_idx").on(t.workspaceId, t.ownerId)],
);

export const events = pgTable(
  "team_events",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    location: text("location").notNull().default(""),
    startsAt: at("starts_at").notNull(),
    endsAt: at("ends_at").notNull(),
    attendees: jsonb("attendees").$type<string[]>().notNull().default([]),
    /** Files added in this event, seen by the same people as it is. On a repeating event, only on the row that stands for them all. */
    uploads: jsonb("uploads").$type<string[]>().notNull().default([]),
    /** Null when everyone in the workspace can see it; otherwise only this person can. The same for every time of a repeating event. */
    ownerId: text("owner_id"),
    /** The team calendar it's in: only the people in that see it. The same for every time too. Deleting a calendar mustn't show its events to everyone. */
    teamCalendarId: text("team_calendar_id").references(() => teamCalendars.id, { onDelete: "cascade" }),
    /** One of the workspace's own words for kinds of events. Empty for none. */
    category: text("category").notNull().default(""),
    /** From midnight to midnight UTC, whatever anyone's time zone. */
    allDay: boolean("all_day").notNull().default(false),
    /** The connected calendar it's also in, and what it's called there once it is. */
    calendarId: text("calendar_id").references(() => calendars.id, { onDelete: "set null" }),
    externalId: text("external_id"),
    /** What that calendar said last. Comparing with it shows which side changed what. */
    remote: jsonb("remote").$type<RemoteEvent>(),
    /** Goes up with every change here. Not the same as `syncedRev` when there's something to send. */
    rev: integer("rev").notNull().default(0),
    syncedRev: integer("synced_rev").notNull().default(0),
    /** What was last sent there, until its answer comes. If that's lost, this tells our own change from one of theirs. */
    sending: jsonb("sending").$type<SentEvent>(),
    /** Why the last change wasn't accepted there. */
    syncError: text("sync_error"),
    /** Whose clock a repeating event keeps to. */
    tz: text("tz").notNull().default("UTC"),
    /** An iCalendar RRULE. This row is then the first time, and stands for them all. */
    rule: text("rule"),
    /** When the last time ends. Null when it doesn't repeat. */
    seriesEndsAt: at("series_ends_at"),
    /** When times that were removed would have started. */
    exdates: jsonb("exdates").$type<string[]>().notNull().default([]),
    /** One time of a repeating event that was changed on its own, and when it was going to start. */
    seriesId: text("series_id").references((): AnyPgColumn => events.id, { onDelete: "cascade" }),
    slot: at("slot"),
    /** How calendars elsewhere know it. */
    uid: text("uid").notNull(),
    /** Goes up with every change guests are told about. */
    sequence: integer("sequence").notNull().default(0),
    /** What `sequence` was when it last moved. Answers from before that are out of date. */
    movedSequence: integer("moved_sequence").notNull().default(0),
    /** Where invitations go out from, once someone outside is invited. */
    mailboxId: text("mailbox_id").references(() => mailboxes.id, { onDelete: "set null" }),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
  },
  (t) => [
    index("team_events_time_idx").on(t.workspaceId, t.startsAt),
    index("team_events_series_idx").on(t.workspaceId, t.seriesEndsAt).where(sql`${t.rule} IS NOT NULL`),
    uniqueIndex("team_events_slot_key").on(t.seriesId, t.slot),
    index("team_events_uid_idx").on(t.uid),
    uniqueIndex("team_events_external_key").on(t.calendarId, t.externalId),
    index("team_events_team_calendar_idx").on(t.teamCalendarId),
    check("team_events_seen_by", sql`${t.teamCalendarId} IS NULL OR (${t.ownerId} IS NULL AND ${t.calendarId} IS NULL)`),
    check("team_events_calendar", sql`${t.calendarId} IS NULL OR (${t.rule} IS NULL AND ${t.seriesId} IS NULL)`),
    searchable("team_events_title_search", t.title),
    check("team_events_order", sql`${t.endsAt} > ${t.startsAt}`),
    check("team_events_slot", sql`(${t.seriesId} IS NULL) = (${t.slot} IS NULL) AND (${t.seriesId} IS NULL OR ${t.rule} IS NULL)`),
    check("team_events_rule", sql`(${t.rule} IS NULL) = (${t.seriesEndsAt} IS NULL)`),
  ],
);

export const GUEST_STATUSES = ["asked", "accepted", "tentative", "declined"] as const;
export type GuestStatus = (typeof GUEST_STATUSES)[number];

/** What someone means to do on a day, in their own order. It says nothing about when a task is due, and nobody else sees it. */
export const dayPlans = pgTable(
  "team_day_plans",
  {
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    kind: text("kind").$type<PlanKind>().notNull(),
    entityId: text("entity_id").notNull(),
    /** On that person's own clock. */
    plannedOn: date("planned_on", { mode: "string" }).notNull(),
    plannedOrder: integer("planned_order").notNull(),
    evening: boolean("evening").notNull().default(false),
    /** The private event that keeps time for a task. */
    blockId: text("block_id").references(() => events.id, { onDelete: "set null" }),
  },
  // One thing is planned for one day at a time.
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.kind, t.entityId] }), index("team_day_plans_day_idx").on(t.workspaceId, t.userId, t.plannedOn), index("team_day_plans_block_idx").on(t.blockId)],
);

/** What someone wrote about a day, and whether they've planned it and looked back on it. */
export const dayNotes = pgTable(
  "team_day_notes",
  { workspaceId: workspace(), userId: text("user_id").notNull(), day: date("day", { mode: "string" }).notNull(), body: text("body").notNull().default(""), plannedAt: at("planned_at"), reviewedAt: at("reviewed_at") },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.day] })],
);

/** What people here said about coming to an event and all its times. No row until they answer. */
export const eventAnswers = pgTable(
  "team_event_answers",
  {
    eventId: text("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    status: text("status", { enum: GUEST_STATUSES }).notNull(),
    /** Answers for single times of a repeating event, by when the time was going to start. */
    slots: jsonb("slots").$type<Record<string, GuestStatus>>().notNull().default({}),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] })],
);

/** How someone uses the calendar. No row means as it comes. */
export const calendarPrefs = pgTable(
  "team_calendar_prefs",
  {
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    /** Minutes before an event to be reminded. Null for not at all. */
    remind: integer("remind").default(DEFAULT_REMINDER),
    /** Also about events from connected calendars, which may remind them already. */
    remindSynced: boolean("remind_synced").notNull().default(true),
    /** Whether colleagues can see when events only they can see take their time. Never what they are. */
    shareBusy: boolean("share_busy").notNull().default(false),
    /** Whether events they make start out with a link to a call. */
    callLinks: boolean("call_links").notNull().default(false),
    tz: text("tz").notNull().default("UTC"),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** A reminder someone chose for one event, in place of their usual one. */
export const eventReminders = pgTable(
  "team_event_reminders",
  {
    eventId: text("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    /** Null for none. */
    minutes: integer("minutes"),
    /** Others they want besides that one. */
    more: jsonb("more").$type<number[]>().notNull().default([]),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] })],
);

/** Reminders given, so each is given once. Cleared when the event is over. */
export const remindersGiven = pgTable(
  "team_reminders_given",
  {
    eventId: text("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    startsAt: at("starts_at").notNull(),
    /** Which one: how many minutes before. Those given before there could be several have -1, and count as the last. */
    minutes: integer("minutes").notNull().default(-1),
    clearAt: at("clear_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId, t.startsAt, t.minutes] }), index("team_reminders_given_clear_idx").on(t.clearAt)],
);

/** When someone can be booked by people outside. Nobody can be until they've set this themselves. */
export const availability = pgTable(
  "team_availability",
  {
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    tz: text("tz").notNull(),
    hours: jsonb("hours").$type<WeekHours>().notNull(),
    bufferBefore: integer("buffer_before").notNull().default(0),
    bufferAfter: integer("buffer_after").notNull().default(0),
    noticeHours: integer("notice_hours").notNull().default(24),
    /** Days with hours of their own. None at all is a day off. */
    special: jsonb("special").$type<SpecialHours>().notNull().default({}),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** A public page where people outside book a time. */
export const bookingPages = pgTable(
  "team_booking_pages",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    /** Its address, `/book/<slug>`. */
    slug: text("slug").notNull(),
    /** Whose page it is. Events are made and invitations sent as them. */
    ownerId: text("owner_id").notNull(),
    title: text("title").notNull(),
    intro: text("intro").notNull().default(""),
    location: text("location").notNull().default(""),
    mode: text("mode").$type<BookingMode>().notNull(),
    hosts: jsonb("hosts").$type<string[]>().notNull(),
    /** Minutes, in the order they're offered. */
    durations: jsonb("durations").$type<number[]>().notNull(),
    daysAhead: integer("days_ahead").notNull(),
    tz: text("tz").notNull(),
    mailboxId: text("mailbox_id").references(() => mailboxes.id, { onDelete: "set null" }),
    isOpen: boolean("is_open").notNull().default(true),
    /** Bookings taken for one day, at most. */
    perDay: integer("per_day"),
    /** What guests are asked besides their name and address. */
    questions: jsonb("questions").$type<BookingQuestion[]>().notNull().default([]),
    createdAt: created(),
  },
  (t) => [uniqueIndex("team_booking_pages_slug_key").on(t.slug), index("team_booking_pages_workspace_idx").on(t.workspaceId)],
);

/** What was booked. The guest's name and address are on the event, and go with it. */
export const bookings = pgTable(
  "team_bookings",
  {
    eventId: text("event_id").primaryKey().references(() => events.id, { onDelete: "cascade" }),
    pageId: text("page_id").references(() => bookingPages.id, { onDelete: "set null" }),
    /** Whose turn it was, on a page where people take turns. */
    hostId: text("host_id"),
    /** What the guest wrote. It isn't in the event's text, which is mailed out. */
    note: text("note").notNull().default(""),
    answers: jsonb("answers").$type<{ question: string; answer: string }[]>().notNull().default([]),
    /** Whose booking it is. Others may be invited to the event later. */
    email: text("email").notNull().default(""),
    name: text("name").notNull().default(""),
    /** When the guest called it off. The event stays, so its people see that it's off. */
    cancelledAt: at("cancelled_at"),
    /** In the link the guest can move or cancel it with. Only ever shown to them. */
    token: text("token"),
    /** The guest didn't turn up. */
    missed: boolean("missed").notNull().default(false),
    createdAt: created(),
  },
  (t) => [index("team_bookings_page_idx").on(t.pageId, t.createdAt), uniqueIndex("team_bookings_token_key").on(t.token)],
);

/** People outside the workspace, invited by mail to an event and all its times. */
export const eventGuests = pgTable(
  "team_event_guests",
  {
    eventId: text("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
    /** Lowercase. */
    email: text("email").notNull(),
    name: text("name").notNull().default(""),
    status: text("status", { enum: GUEST_STATUSES }).notNull().default("asked"),
    /** When they answered, by their own calendar. */
    answeredAt: at("answered_at"),
    /** Answers for single times of a repeating event, by when the time was going to start. */
    slots: jsonb("slots").$type<Record<string, { status: GuestStatus; at: string }>>().notNull().default({}),
    /** The conversation their invitation started. */
    threadId: text("thread_id").references(() => mailThreads.id, { onDelete: "set null" }),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.email] })],
);

/* ---- Databases ---- */

/** A table people make for themselves: anything that isn't a task or a contact. */
export const databases = pgTable(
  "team_databases",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    name: text("name").notNull(),
    /** In the order they're shown. Every row also has a name. */
    fields: jsonb("fields").$type<TableField[]>().notNull().default([]),
    /** What new rows can start with. */
    templates: jsonb("templates").$type<RowTemplate[]>().notNull().default([]),
    /** The highest number a row has had, so none is given twice. */
    lastNumber: integer("last_number").notNull().default(0),
    /** Only for whoever made it, and those they share it with. That goes for everything in it. */
    isPrivate: boolean("is_private").notNull().default(false),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    ...trash,
  },
  (t) => [index("team_databases_workspace_idx").on(t.workspaceId), index("team_databases_deleted_idx").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`)],
);

export const tableRows = pgTable(
  "team_rows",
  {
    id: text("id").primaryKey(),
    databaseId: text("database_id").notNull().references(() => databases.id, { onDelete: "cascade" }),
    /** Counts up in the order rows were added. */
    number: integer("number").notNull(),
    name: text("name").notNull().default(""),
    /** By field ID. Always matches the fields' types: changing one rewrites the rows. */
    data: jsonb("data").$type<RowData>().notNull().default({}),
    /** What search looks through. */
    search: text("search").notNull().default(""),
    createdBy: text("created_by").notNull(),
    createdAt: created(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    /** Null when it was last changed before this was kept. */
    updatedBy: text("updated_by"),
    ...trash,
  },
  (t) => [uniqueIndex("team_rows_number_key").on(t.databaseId, t.number), searchable("team_rows_search", t.search), index("team_rows_deleted_idx").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`)],
);

/** What a row says as a page of its own, edited like a note. Only rows someone has written in have one. */
export const rowBodies = pgTable(
  "team_row_bodies",
  {
    rowId: text("row_id").primaryKey().references(() => tableRows.id, { onDelete: "cascade" }),
    /** What it says as plain text, for reading and searching. */
    text: text("text").notNull().default(""),
    /** The last of its updates. */
    seq: integer("seq").notNull().default(0),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [searchable("team_row_bodies_text_idx", t.text)],
);
/** Its edits, as Yjs updates. */
export const rowUpdates = pgTable(
  "team_row_updates",
  { rowId: text("row_id").notNull().references(() => tableRows.id, { onDelete: "cascade" }), seq: integer("seq").notNull(), data: bytes("data").notNull() },
  (t) => [primaryKey({ columns: [t.rowId, t.seq] })],
);

/** Two rows linked through a pair of fields, one in each database. Kept once, and read from both sides. */
export const rowLinks = pgTable(
  "team_row_links",
  {
    /** The pair of fields. */
    relation: text("relation").notNull(),
    /** The row on the side where the pair was made. */
    a: text("a").notNull().references(() => tableRows.id, { onDelete: "cascade" }),
    b: text("b").notNull().references(() => tableRows.id, { onDelete: "cascade" }),
    /** The order they were linked in. */
    number: bigserial("number", { mode: "number" }),
  },
  (t) => [primaryKey({ columns: [t.relation, t.a, t.b] }), index("team_row_links_a_idx").on(t.a), index("team_row_links_b_idx").on(t.b)],
);

/** A saved way of looking at a database, shared with everyone. */
export const tableViews = pgTable(
  "team_views",
  {
    id: text("id").primaryKey(),
    databaseId: text("database_id").notNull().references(() => databases.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    config: jsonb("config").$type<SavedConfig>().notNull(),
    /** The order they're shown in. Those with the same go by age. */
    position: integer("position").notNull().default(0),
    createdAt: created(),
  },
  (t) => [index("team_views_database_idx").on(t.databaseId)],
);

/* ---- Across apps ---- */

/** One thing pointing at another. Shown on both. */
export const links = pgTable(
  "team_links",
  {
    workspaceId: workspace(),
    fromKind: text("from_kind").notNull(),
    fromId: text("from_id").notNull(),
    toKind: text("to_kind").notNull(),
    toId: text("to_id").notNull(),
    /** `mention` links follow the text they came from; `source` links record what something was made from; `attached` ones were put there by hand. */
    source: text("source", { enum: ["mention", "source", "attached"] }).notNull(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.fromKind, t.fromId, t.toKind, t.toId, t.source] }), index("team_links_to_idx").on(t.workspaceId, t.toKind, t.toId)],
);

export { NOTIFICATION_TYPES, type NotificationType };

export const notifications = pgTable(
  "team_notifications",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    type: text("type", { enum: NOTIFICATION_TYPES }).notNull(),
    kind: text("kind").notNull(),
    entityId: text("entity_id").notNull(),
    /** Null when it came from outside, such as incoming mail. */
    actorId: text("actor_id"),
    excerpt: text("excerpt").notNull().default(""),
    createdAt: created(),
    readAt: at("read_at"),
    doneAt: at("done_at"),
    /** Hidden from the open inbox until then. Null when it isn't snoozed. */
    snoozedUntilAt: at("snoozed_until_at"),
    /** When to push it to its person's devices, if it's still unread then. Null when there's nothing to push. */
    pushAt: at("push_at"),
    /** Devices it still has to reach, when it has reached the others. Null means all of them. */
    pushTo: text("push_to").array(),
  },
  (t) => [
    index("team_notifications_push_idx").on(t.pushAt).where(sql`${t.pushAt} IS NOT NULL`),
    index("team_notifications_list_idx").on(t.workspaceId, t.userId, t.doneAt, t.createdAt),
    index("team_notifications_snoozed_idx").on(t.workspaceId, t.userId, t.snoozedUntilAt),
    // Repeats about the same thing update one row until it's dealt with.
    uniqueIndex("team_notifications_open_key").on(t.workspaceId, t.userId, t.type, t.kind, t.entityId).where(sql`${t.doneAt} IS NULL`),
  ],
);

/** How someone hears about notifications outside the app. No row, or no device and no digest, means they don't. */
export const noticeSettings = pgTable(
  "team_notice_settings",
  {
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    kinds: jsonb("kinds").$type<NoticeKind[]>().notNull(),
    /** Whether messages say who and what, instead of only that there's something. */
    details: boolean("details").notNull().default(false),
    tz: text("tz").notNull(),
    /** Minutes after midnight, there. Both or neither. */
    quietFrom: integer("quiet_from"),
    quietTo: integer("quiet_to"),
    digest: boolean("digest").notNull().default(false),
    digestHour: integer("digest_hour").notNull().default(8),
    /** The day of the last digest that's dealt with, and when that was. */
    digestDay: date("digest_day", { mode: "string" }),
    digestedAt: at("digested_at"),
    /** One is being sent, or failed: nobody tries before then. */
    digestHeldUntil: at("digest_held_until"),
    /** The hour someone is told what's due today, there. Null for not at all. */
    dueHour: integer("due_hour"),
    /** The last day that's been dealt with. */
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), check("team_notice_settings_quiet", sql`(${t.quietFrom} IS NULL) = (${t.quietTo} IS NULL)`)],
);

/** What someone keeps out of their inbox, and what comes first in it. No row means everything arrives, newest first. */
export const inboxRules = pgTable(
  "team_inbox_rules",
  {
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    offTypes: jsonb("off_types").$type<NotificationType[]>().notNull(),
    offSources: jsonb("off_sources").$type<InboxSource[]>().notNull(),
    pinned: jsonb("pinned").$type<NotificationType[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** Browsers someone has turned pushes on in. */
export const pushDevices = pgTable(
  "team_push_devices",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    /** Where the browser's maker takes messages for it. Whoever knows it still can't write one without our key. */
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    label: text("label").notNull(),
    /** The last day it was told what's due, so it's told once, and tried again by itself if it couldn't be reached. */
    dueDay: date("due_day", { mode: "string" }),
    createdAt: created(),
  },
  (t) => [uniqueIndex("team_push_devices_endpoint_key").on(t.endpoint), index("team_push_devices_user_idx").on(t.workspaceId, t.userId)],
);

/** Channels and things someone doesn't want to hear about outside the app. */
export const mutes = pgTable(
  "team_mutes",
  { workspaceId: workspace(), userId: text("user_id").notNull(), kind: text("kind").notNull(), entityId: text("entity_id").notNull(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.kind, t.entityId] })],
);

/** What someone keeps at hand in the sidebar. Only they see it there. */
export const favourites = pgTable(
  "team_favourites",
  { workspaceId: workspace(), userId: text("user_id").notNull(), kind: text("kind").notNull(), entityId: text("entity_id").notNull(), createdAt: created() },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.kind, t.entityId] })],
);

/** Whether a workspace has the assistant, and what it may read. No row means it's off. */
export const assistantSettings = pgTable("team_assistant", {
  workspaceId: workspace().primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  /** The one for everyone. Null when each person uses their own. */
  provider: text("provider", { enum: PROVIDERS }),
  baseUrl: text("base_url"),
  model: text("model").notNull(),
  /** The providers people may use, when each uses their own key or plan. */
  people: jsonb("people").$type<Provider[]>().notNull().default([]),
  /** The provider's key, sealed. */
  secret: text("secret"),
  excludeMail: boolean("exclude_mail").notNull().default(true),
  excludePrivate: boolean("exclude_private").notNull().default(true),
  excludeResponses: boolean("exclude_responses").notNull().default(true),
  updatedBy: text("updated_by").notNull(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

/** The provider a person uses for their own questions, when each person uses their own. */
export const assistantOwn = pgTable(
  "team_assistant_own",
  {
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    provider: text("provider", { enum: PROVIDERS }).notNull(),
    model: text("model").notNull(),
    /** Their key, sealed. Null for ChatGPT, whose sign-in is kept with the account. */
    secret: text("secret"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/**
 * A person's own ChatGPT account, for when they use its plan for their questions.
 * Kept without its sign-in after disconnecting, as OpenAI wants the same registration used again.
 */
export const assistantAccounts = pgTable(
  "team_assistant_accounts",
  {
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    /** What OpenAI calls this platform for this account. */
    clientId: text("client_id").notNull(),
    /** What OpenAI calls this server. The same for everyone on it. */
    hostId: text("host_id").notNull(),
    subject: text("subject").notNull(),
    email: text("email").notNull(),
    /** Its tokens, sealed. Null when signed out. */
    secret: text("secret"),
    expiresAt: at("expires_at"),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** A question to the assistant. Only the person who asked sees it. Deleted after a while. */
export const assistantRuns = pgTable(
  "team_assistant_runs",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    userId: text("user_id").notNull(),
    /** The first question of the conversation this follows up on. Null for a first question. */
    threadId: text("thread_id"),
    question: text("question").notNull(),
    /** What was open when it was asked. `action` is what was chosen, or null if they typed a question. */
    about: jsonb("about").$type<{ kind: string; id: string; action: string | null; selection?: string }>(),
    tz: text("tz").notNull(),
    status: text("status", { enum: ["waiting", "running", "done", "failed", "stopped"] }).notNull().default("waiting"),
    answer: text("answer").notNull().default(""),
    problem: text("problem"),
    /** Everything sent to the provider, in order, and where it went. Saved before it's sent. */
    sent: jsonb("sent").$type<{ what: string; text: string }[]>().notNull().default([]),
    sentTo: text("sent_to"),
    /** Which settings and provider it was answered with. A follow-up needs the same. */
    basis: text("basis"),
    /** What the answer used. Shown only as far as the person can see it now. */
    used: jsonb("used").$type<{ kind: string; id: string; cited: boolean }[]>().notNull().default([]),
    /** Everything it was told of, by a tool or in earlier answers. If any of it is out of reach, a follow-up doesn't get this answer or its drafts. */
    sources: jsonb("sources").$type<{ kind: string; id: string }[]>().notNull().default([]),
    createdAt: created(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("team_assistant_runs_thread_idx").on(t.threadId),
    index("team_assistant_runs_list_idx").on(t.workspaceId, t.userId, t.createdAt),
    // One at a time each.
    uniqueIndex("team_assistant_runs_open_key").on(t.workspaceId, t.userId).where(sql`${t.status} IN ('waiting', 'running')`),
  ],
);

/** Something the assistant would like to do. Nothing happens until the person who asked approves it. */
export const assistantDrafts = pgTable(
  "team_assistant_drafts",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    runId: text("run_id").references(() => assistantRuns.id, { onDelete: "set null" }),
    userId: text("user_id").notNull(),
    action: text("action").notNull(),
    args: jsonb("args").$type<Record<string, unknown>>().notNull(),
    /** `approving` lasts only while it's being done. One left like that was interrupted, and isn't done again. */
    status: text("status", { enum: ["pending", "approving", "approved", "rejected"] }).notNull().default("pending"),
    decidedBy: text("decided_by"),
    decidedAt: at("decided_at"),
    /** What it made or changed. Kept, so that always shows who approved it. */
    madeKind: text("made_kind"),
    madeId: text("made_id"),
    createdAt: created(),
  },
  (t) => [index("team_assistant_drafts_run_idx").on(t.runId, t.createdAt), index("team_assistant_drafts_made_idx").on(t.workspaceId, t.madeKind, t.madeId)],
);

/** A question worth asking again. Someone's own, or for the whole workspace. */
export const assistantPrompts = pgTable(
  "team_assistant_prompts",
  {
    id: text("id").primaryKey(),
    workspaceId: workspace(),
    /** Who made it. Shared ones stay with the workspace. */
    ownerId: text("owner_id").notNull(),
    shared: boolean("shared").notNull().default(false),
    name: text("name").notNull(),
    text: text("text").notNull(),
    createdAt: created(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [index("team_assistant_prompts_idx").on(t.workspaceId, t.ownerId)],
);

export type AssistantSettingsRow = typeof assistantSettings.$inferSelect;
export type AssistantRunRow = typeof assistantRuns.$inferSelect;
export type AssistantDraftRow = typeof assistantDrafts.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type TaskViewRow = typeof taskViews.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type ActivityRow = typeof activity.$inferSelect;
export type NoteRow = typeof notes.$inferSelect;
export type NoteVersionRow = typeof noteVersions.$inferSelect;
export type FolderRow = typeof folders.$inferSelect;
export type FileRow = typeof files.$inferSelect;
export type FileVersionRow = typeof fileVersions.$inferSelect;
export type ChannelRow = typeof channels.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type MailboxRow = typeof mailboxes.$inferSelect;
export type MailLabelRow = typeof mailLabels.$inferSelect;
export type MailRuleRow = typeof mailRules.$inferSelect;
export type MailSearchRow = typeof mailSearches.$inferSelect;
export type MailSnippetRow = typeof mailSnippets.$inferSelect;
export type MailThreadRow = typeof mailThreads.$inferSelect;
export type MailMessageRow = typeof mailMessages.$inferSelect;
export type MailDraftRow = typeof mailDrafts.$inferSelect;
export type MailAttachmentRow = typeof mailAttachments.$inferSelect;
export type ContactRow = typeof contacts.$inferSelect;
export type CompanyRow = typeof companies.$inferSelect;
export type NoticeSettingsRow = typeof noticeSettings.$inferSelect;
export type PushDeviceRow = typeof pushDevices.$inferSelect;
export type TeamCalendarRow = typeof teamCalendars.$inferSelect;
export type EventTemplateRow = typeof eventTemplates.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type CalendarRow = typeof calendars.$inferSelect;
export type GuestRow = typeof guests.$inferSelect;
export type PullRow = typeof pulls.$inferSelect;
export type AvailabilityRow = typeof availability.$inferSelect;
export type BookingPageRow = typeof bookingPages.$inferSelect;
export type EventGuestRow = typeof eventGuests.$inferSelect;
export type EventAnswerRow = typeof eventAnswers.$inferSelect;
export type DayPlanRow = typeof dayPlans.$inferSelect;
export type CalendarPrefsRow = typeof calendarPrefs.$inferSelect;
export type EventCopyRow = typeof eventCopies.$inferSelect;
export type BookingRow = typeof bookings.$inferSelect;
export type DatabaseRow = typeof databases.$inferSelect;
export type TableRow = typeof tableRows.$inferSelect;
export type TableViewRow = typeof tableViews.$inferSelect;
export type NotificationRow = typeof notifications.$inferSelect;
