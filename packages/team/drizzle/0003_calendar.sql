CREATE TABLE "team_event_guests" (
	"event_id" text NOT NULL,
	"email" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'asked' NOT NULL,
	"answered_at" timestamp (3) with time zone,
	"slots" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"thread_id" text,
	CONSTRAINT "team_event_guests_event_id_email_pk" PRIMARY KEY("event_id","email")
);
--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "tz" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "rule" text;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "series_ends_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "exdates" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "series_id" text;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "slot" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "uid" text;--> statement-breakpoint
UPDATE "team_events" SET "uid" = lower("id") || '@docket';--> statement-breakpoint
ALTER TABLE "team_events" ALTER COLUMN "uid" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "sequence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "moved_sequence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "mailbox_id" text;--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD COLUMN "calendar" jsonb;--> statement-breakpoint
ALTER TABLE "team_event_guests" ADD CONSTRAINT "team_event_guests_event_id_team_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."team_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_event_guests" ADD CONSTRAINT "team_event_guests_thread_id_team_mail_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."team_mail_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_events" ADD CONSTRAINT "team_events_series_id_team_events_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."team_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_events" ADD CONSTRAINT "team_events_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_events_series_idx" ON "team_events" USING btree ("workspace_id","series_ends_at") WHERE "team_events"."rule" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "team_events_slot_key" ON "team_events" USING btree ("series_id","slot");--> statement-breakpoint
CREATE INDEX "team_events_uid_idx" ON "team_events" USING btree ("uid");--> statement-breakpoint
ALTER TABLE "team_events" ADD CONSTRAINT "team_events_slot" CHECK (("team_events"."series_id" IS NULL) = ("team_events"."slot" IS NULL) AND ("team_events"."series_id" IS NULL OR "team_events"."rule" IS NULL));--> statement-breakpoint
ALTER TABLE "team_events" ADD CONSTRAINT "team_events_rule" CHECK (("team_events"."rule" IS NULL) = ("team_events"."series_ends_at" IS NULL));