CREATE TABLE "team_activity" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor_id" text NOT NULL,
	"type" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_channel_members" (
	"channel_id" text NOT NULL,
	"user_id" text NOT NULL,
	"last_read_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"joined_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_channel_members_channel_id_user_id_pk" PRIMARY KEY("channel_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"type" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"topic" text DEFAULT '' NOT NULL,
	"dm_key" text,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_channels_dm" CHECK (("team_channels"."type" = 'dm') = ("team_channels"."dm_key" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "team_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"author_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text DEFAULT '' NOT NULL,
	"company" text DEFAULT '' NOT NULL,
	"role" text DEFAULT '' NOT NULL,
	"stage" text DEFAULT 'lead' NOT NULL,
	"owner_id" text,
	"about" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_contacts_stage" CHECK ("team_contacts"."stage" IN ('lead', 'talking', 'active', 'past'))
);
--> statement-breakpoint
CREATE TABLE "team_counters" (
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"value" integer NOT NULL,
	CONSTRAINT "team_counters_workspace_id_name_pk" PRIMARY KEY("workspace_id","name")
);
--> statement-breakpoint
CREATE TABLE "team_events" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"ends_at" timestamp (3) with time zone NOT NULL,
	"attendees" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_events_order" CHECK ("team_events"."ends_at" > "team_events"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "team_links" (
	"workspace_id" text NOT NULL,
	"from_kind" text NOT NULL,
	"from_id" text NOT NULL,
	"to_kind" text NOT NULL,
	"to_id" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_links_from_kind_from_id_to_kind_to_id_source_pk" PRIMARY KEY("from_kind","from_id","to_kind","to_id","source")
);
--> statement-breakpoint
CREATE TABLE "team_mail_attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"message_id" text NOT NULL,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"storage_key" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_mail_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"mailbox_id" text NOT NULL,
	"message_id" text NOT NULL,
	"refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sender" jsonb NOT NULL,
	"recipients" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cc" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"sent_at" timestamp (3) with time zone NOT NULL,
	"state" text NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone,
	"author_id" text
);
--> statement-breakpoint
CREATE TABLE "team_mail_threads" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"mailbox_id" text NOT NULL,
	"subject" text NOT NULL,
	"snippet" text DEFAULT '' NOT NULL,
	"last_at" timestamp (3) with time zone NOT NULL,
	"unread" boolean DEFAULT true NOT NULL,
	"archived_at" timestamp (3) with time zone,
	"assignee_id" text
);
--> statement-breakpoint
CREATE TABLE "team_mailboxes" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"owner_id" text,
	"transport" text NOT NULL,
	"config" jsonb,
	"secret" text,
	"uid_validity" text,
	"last_uid" integer DEFAULT 0 NOT NULL,
	"last_sync_at" timestamp (3) with time zone,
	"last_error" text,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_mailboxes_config" CHECK ("team_mailboxes"."transport" = 'local' OR ("team_mailboxes"."config" IS NOT NULL AND "team_mailboxes"."secret" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "team_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"parent_id" text,
	"author_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp (3) with time zone,
	"deleted_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "team_note_updates" (
	"note_id" text NOT NULL,
	"seq" integer NOT NULL,
	"data" "bytea" NOT NULL,
	CONSTRAINT "team_note_updates_note_id_seq_pk" PRIMARY KEY("note_id","seq")
);
--> statement-breakpoint
CREATE TABLE "team_note_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"note_id" text NOT NULL,
	"text" text NOT NULL,
	"saved_at" timestamp (3) with time zone NOT NULL,
	"saved_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"title" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"is_private" boolean DEFAULT false NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"actor_id" text,
	"excerpt" text DEFAULT '' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp (3) with time zone,
	"done_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "team_projects" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"archived_at" timestamp (3) with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_reactions" (
	"message_id" text NOT NULL,
	"user_id" text NOT NULL,
	"emoji" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_reactions_message_id_user_id_emoji_pk" PRIMARY KEY("message_id","user_id","emoji")
);
--> statement-breakpoint
CREATE TABLE "team_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'todo' NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"assignee_id" text,
	"project_id" text,
	"due_on" date,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "team_tasks_status" CHECK ("team_tasks"."status" IN ('backlog', 'todo', 'doing', 'done', 'cancelled')),
	CONSTRAINT "team_tasks_priority" CHECK ("team_tasks"."priority" BETWEEN 0 AND 3)
);
--> statement-breakpoint
ALTER TABLE "team_channel_members" ADD CONSTRAINT "team_channel_members_channel_id_team_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."team_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_attachments" ADD CONSTRAINT "team_mail_attachments_message_id_team_mail_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."team_mail_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD CONSTRAINT "team_mail_messages_thread_id_team_mail_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."team_mail_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD CONSTRAINT "team_mail_messages_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD CONSTRAINT "team_mail_threads_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_messages" ADD CONSTRAINT "team_messages_channel_id_team_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."team_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_messages" ADD CONSTRAINT "team_messages_parent_id_team_messages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."team_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_note_updates" ADD CONSTRAINT "team_note_updates_note_id_team_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."team_notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_note_versions" ADD CONSTRAINT "team_note_versions_note_id_team_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."team_notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_reactions" ADD CONSTRAINT "team_reactions_message_id_team_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."team_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_tasks" ADD CONSTRAINT "team_tasks_project_id_team_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."team_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_activity_entity_idx" ON "team_activity" USING btree ("kind","entity_id","at");--> statement-breakpoint
CREATE INDEX "team_channel_members_user_idx" ON "team_channel_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_channels_name_key" ON "team_channels" USING btree ("workspace_id","name") WHERE "team_channels"."type" <> 'dm';--> statement-breakpoint
CREATE UNIQUE INDEX "team_channels_dm_key" ON "team_channels" USING btree ("workspace_id","dm_key");--> statement-breakpoint
CREATE INDEX "team_comments_entity_idx" ON "team_comments" USING btree ("kind","entity_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "team_contacts_email_key" ON "team_contacts" USING btree ("workspace_id","email");--> statement-breakpoint
CREATE INDEX "team_events_time_idx" ON "team_events" USING btree ("workspace_id","starts_at");--> statement-breakpoint
CREATE INDEX "team_links_to_idx" ON "team_links" USING btree ("workspace_id","to_kind","to_id");--> statement-breakpoint
CREATE INDEX "team_mail_attachments_message_idx" ON "team_mail_attachments" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_mail_messages_id_key" ON "team_mail_messages" USING btree ("mailbox_id","message_id");--> statement-breakpoint
CREATE INDEX "team_mail_messages_thread_idx" ON "team_mail_messages" USING btree ("thread_id","sent_at");--> statement-breakpoint
CREATE INDEX "team_mail_messages_sender_idx" ON "team_mail_messages" USING btree (lower("sender" ->> 'address'));--> statement-breakpoint
CREATE INDEX "team_mail_messages_outbox_idx" ON "team_mail_messages" USING btree ("next_attempt_at") WHERE "team_mail_messages"."state" IN ('queued', 'sending');--> statement-breakpoint
CREATE INDEX "team_mail_threads_list_idx" ON "team_mail_threads" USING btree ("mailbox_id","last_at");--> statement-breakpoint
CREATE INDEX "team_mail_threads_assignee_idx" ON "team_mail_threads" USING btree ("workspace_id","assignee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_mailboxes_address_key" ON "team_mailboxes" USING btree ("workspace_id","address","owner_id") WHERE "team_mailboxes"."owner_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "team_mailboxes_shared_key" ON "team_mailboxes" USING btree ("workspace_id","address") WHERE "team_mailboxes"."owner_id" IS NULL;--> statement-breakpoint
CREATE INDEX "team_messages_channel_idx" ON "team_messages" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE INDEX "team_messages_parent_idx" ON "team_messages" USING btree ("parent_id","created_at");--> statement-breakpoint
CREATE INDEX "team_note_versions_note_idx" ON "team_note_versions" USING btree ("note_id","saved_at");--> statement-breakpoint
CREATE INDEX "team_notes_workspace_idx" ON "team_notes" USING btree ("workspace_id","updated_at");--> statement-breakpoint
CREATE INDEX "team_notifications_list_idx" ON "team_notifications" USING btree ("workspace_id","user_id","done_at","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "team_notifications_open_key" ON "team_notifications" USING btree ("workspace_id","user_id","type","kind","entity_id") WHERE "team_notifications"."done_at" IS NULL;--> statement-breakpoint
CREATE INDEX "team_projects_workspace_idx" ON "team_projects" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_tasks_number_key" ON "team_tasks" USING btree ("workspace_id","number");--> statement-breakpoint
CREATE INDEX "team_tasks_list_idx" ON "team_tasks" USING btree ("workspace_id","status","assignee_id");--> statement-breakpoint
CREATE INDEX "team_tasks_due_idx" ON "team_tasks" USING btree ("workspace_id","due_on");