ALTER TABLE "team_events" ADD COLUMN "sending" jsonb;--> statement-breakpoint
ALTER TABLE "team_mailboxes" ADD COLUMN "held_until" timestamp (3) with time zone;