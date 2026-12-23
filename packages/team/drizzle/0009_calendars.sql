CREATE TABLE "team_calendar_deletions" (
	"event_id" text PRIMARY KEY NOT NULL,
	"calendar_id" text NOT NULL,
	"external_id" text
);
--> statement-breakpoint
CREATE TABLE "team_calendars" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"provider" text NOT NULL,
	"address" text NOT NULL,
	"secret" text NOT NULL,
	"access_secret" text,
	"access_expires_at" timestamp (3) with time zone,
	"signed_out_at" timestamp (3) with time zone,
	"cursor" text,
	"window_end" timestamp (3) with time zone,
	"last_sync_at" timestamp (3) with time zone,
	"last_error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"next_sync_at" timestamp (3) with time zone,
	"held_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "all_day" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "calendar_id" text;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "remote" jsonb;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "rev" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "synced_rev" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_events" ADD COLUMN "sync_error" text;--> statement-breakpoint
ALTER TABLE "team_calendar_deletions" ADD CONSTRAINT "team_calendar_deletions_calendar_id_team_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."team_calendars"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_calendar_deletions_calendar_idx" ON "team_calendar_deletions" USING btree ("calendar_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_calendars_address_key" ON "team_calendars" USING btree ("workspace_id","owner_id","provider","address");--> statement-breakpoint
ALTER TABLE "team_events" ADD CONSTRAINT "team_events_calendar_id_team_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."team_calendars"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_events_external_key" ON "team_events" USING btree ("calendar_id","external_id");--> statement-breakpoint
ALTER TABLE "team_events" ADD CONSTRAINT "team_events_calendar" CHECK ("team_events"."calendar_id" IS NULL OR ("team_events"."rule" IS NULL AND "team_events"."series_id" IS NULL));