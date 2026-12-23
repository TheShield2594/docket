CREATE TABLE "team_availability" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"tz" text NOT NULL,
	"hours" jsonb NOT NULL,
	"buffer_before" integer DEFAULT 0 NOT NULL,
	"buffer_after" integer DEFAULT 0 NOT NULL,
	"notice_hours" integer DEFAULT 24 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_availability_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_booking_pages" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"slug" text NOT NULL,
	"owner_id" text NOT NULL,
	"title" text NOT NULL,
	"intro" text DEFAULT '' NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"mode" text NOT NULL,
	"hosts" jsonb NOT NULL,
	"durations" jsonb NOT NULL,
	"days_ahead" integer NOT NULL,
	"tz" text NOT NULL,
	"mailbox_id" text,
	"is_open" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_bookings" (
	"event_id" text PRIMARY KEY NOT NULL,
	"page_id" text,
	"host_id" text,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_booking_pages" ADD CONSTRAINT "team_booking_pages_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_bookings" ADD CONSTRAINT "team_bookings_event_id_team_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."team_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_bookings" ADD CONSTRAINT "team_bookings_page_id_team_booking_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."team_booking_pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_booking_pages_slug_key" ON "team_booking_pages" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "team_booking_pages_workspace_idx" ON "team_booking_pages" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "team_bookings_page_idx" ON "team_bookings" USING btree ("page_id","created_at");