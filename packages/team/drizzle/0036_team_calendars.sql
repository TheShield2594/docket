CREATE TABLE "team_event_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"event" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_team_calendars" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"colour" text NOT NULL,
	"everyone" boolean DEFAULT false NOT NULL,
	"members" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"hidden_by" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_reminders_given" ADD COLUMN "minutes" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_reminders_given" DROP CONSTRAINT "team_reminders_given_event_id_user_id_starts_at_pk";--> statement-breakpoint
ALTER TABLE "team_reminders_given" ADD CONSTRAINT "team_reminders_given_event_id_user_id_starts_at_minutes_pk" PRIMARY KEY("event_id","user_id","starts_at","minutes");--> statement-breakpoint
ALTER TABLE "team_event_reminders" ADD COLUMN "more" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "team_calendar_id" text;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "category" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_files" ADD COLUMN "team_calendar_id" text;--> statement-breakpoint
CREATE INDEX "team_event_templates_owner_idx" ON "team_event_templates" USING btree ("workspace_id","owner_id");--> statement-breakpoint
CREATE INDEX "team_team_calendars_workspace_idx" ON "team_team_calendars" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "team_events" ADD CONSTRAINT "team_events_team_calendar_id_team_team_calendars_id_fk" FOREIGN KEY ("team_calendar_id") REFERENCES "public"."team_team_calendars"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_files" ADD CONSTRAINT "team_files_team_calendar_id_team_team_calendars_id_fk" FOREIGN KEY ("team_calendar_id") REFERENCES "public"."team_team_calendars"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_events_team_calendar_idx" ON "team_events" USING btree ("team_calendar_id");--> statement-breakpoint
ALTER TABLE "team_events" ADD CONSTRAINT "team_events_seen_by" CHECK ("team_events"."team_calendar_id" IS NULL OR ("team_events"."owner_id" IS NULL AND "team_events"."calendar_id" IS NULL));--> statement-breakpoint
ALTER TABLE "team_files" ADD CONSTRAINT "team_files_calendar" CHECK ("team_files"."team_calendar_id" IS NULL OR ("team_files"."folder_id" IS NULL AND "team_files"."owner_id" IS NULL AND "team_files"."channel_id" IS NULL));