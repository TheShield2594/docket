CREATE TABLE "team_calendar_prefs" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"remind" integer DEFAULT 10,
	"remind_synced" boolean DEFAULT true NOT NULL,
	"share_busy" boolean DEFAULT false NOT NULL,
	"tz" text DEFAULT 'UTC' NOT NULL,
	CONSTRAINT "team_calendar_prefs_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_event_answers" (
	"event_id" text NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"slots" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "team_event_answers_event_id_user_id_pk" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_event_copies" (
	"event_id" text NOT NULL,
	"calendar_id" text NOT NULL,
	"external_id" text,
	"fields" jsonb NOT NULL,
	"gone" boolean DEFAULT false NOT NULL,
	CONSTRAINT "team_event_copies_event_id_calendar_id_pk" PRIMARY KEY("event_id","calendar_id")
);
--> statement-breakpoint
CREATE TABLE "team_event_reminders" (
	"event_id" text NOT NULL,
	"user_id" text NOT NULL,
	"minutes" integer,
	CONSTRAINT "team_event_reminders_event_id_user_id_pk" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_reminders_given" (
	"event_id" text NOT NULL,
	"user_id" text NOT NULL,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"clear_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "team_reminders_given_event_id_user_id_starts_at_pk" PRIMARY KEY("event_id","user_id","starts_at")
);
--> statement-breakpoint
DROP INDEX "team_calendars_address_key";--> statement-breakpoint
ALTER TABLE "team_availability" ADD COLUMN "special" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_booking_pages" ADD COLUMN "per_day" integer;--> statement-breakpoint
ALTER TABLE "team_booking_pages" ADD COLUMN "questions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_bookings" ADD COLUMN "answers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_bookings" ADD COLUMN "email" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_bookings" ADD COLUMN "name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_bookings" ADD COLUMN "cancelled_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_bookings" ADD COLUMN "token" text;--> statement-breakpoint
ALTER TABLE "team_bookings" ADD COLUMN "missed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calendars" ADD COLUMN "account_id" text;--> statement-breakpoint
ALTER TABLE "team_calendars" ADD COLUMN "remote_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calendars" ADD COLUMN "title" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calendars" ADD COLUMN "read_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calendars" ADD COLUMN "colour" text DEFAULT 'grey' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calendars" ADD COLUMN "shown" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calendars" ADD COLUMN "busy" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calendars" ADD COLUMN "takes_bookings" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_event_answers" ADD CONSTRAINT "team_event_answers_event_id_team_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."team_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_event_copies" ADD CONSTRAINT "team_event_copies_calendar_id_team_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."team_calendars"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_event_reminders" ADD CONSTRAINT "team_event_reminders_event_id_team_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."team_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_reminders_given" ADD CONSTRAINT "team_reminders_given_event_id_team_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."team_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_event_copies_calendar_idx" ON "team_event_copies" USING btree ("calendar_id","external_id");--> statement-breakpoint
CREATE INDEX "team_reminders_given_clear_idx" ON "team_reminders_given" USING btree ("clear_at");--> statement-breakpoint
ALTER TABLE "team_calendars" ADD CONSTRAINT "team_calendars_account_id_team_calendars_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."team_calendars"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_bookings_token_key" ON "team_bookings" USING btree ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "team_calendars_address_key" ON "team_calendars" USING btree ("workspace_id","owner_id","provider","address","remote_id");