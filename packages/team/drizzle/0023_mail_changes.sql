ALTER TABLE "team_mail_threads" ADD COLUMN "flagged" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "trashed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "changes" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "changes_rev" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "changes_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "changes_tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "changes_error" text;--> statement-breakpoint
ALTER TABLE "team_mailboxes" ADD COLUMN "writes_back" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "team_mail_threads_changes_idx" ON "team_mail_threads" USING btree ("changes_at") WHERE "team_mail_threads"."changes_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "team_mail_threads_stuck_idx" ON "team_mail_threads" USING btree ("mailbox_id") WHERE "team_mail_threads"."changes_error" IS NOT NULL;