ALTER TABLE "team_mailboxes" ADD COLUMN "access_secret" text;--> statement-breakpoint
ALTER TABLE "team_mailboxes" ADD COLUMN "access_expires_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mailboxes" ADD COLUMN "signed_out_at" timestamp (3) with time zone;