ALTER TABLE "team_mailboxes" ADD COLUMN "failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mailboxes" ADD COLUMN "next_sync_at" timestamp (3) with time zone;