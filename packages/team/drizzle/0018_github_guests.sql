CREATE TABLE "team_github" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"secret" text,
	"complete_on_merge" boolean DEFAULT false NOT NULL,
	"last_error" text,
	"held_until" timestamp (3) with time zone,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_guests" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"name" text NOT NULL,
	"invite_hash" text,
	"session_hash" text,
	"since" timestamp (3) with time zone,
	"invited_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"joined_at" timestamp (3) with time zone,
	"last_seen_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_pulls" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"title" text,
	"author" text,
	"state" text DEFAULT 'unknown' NOT NULL,
	"checks" text DEFAULT 'none' NOT NULL,
	"checked_at" timestamp (3) with time zone,
	"next_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_pulls_workspace_id_id_pk" PRIMARY KEY("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "team_messages" ADD COLUMN "guest_name" text;--> statement-breakpoint
ALTER TABLE "team_guests" ADD CONSTRAINT "team_guests_channel_id_team_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."team_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_guests_channel_idx" ON "team_guests" USING btree ("channel_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_guests_invite_key" ON "team_guests" USING btree ("invite_hash");--> statement-breakpoint
CREATE INDEX "team_pulls_next_idx" ON "team_pulls" USING btree ("next_at");