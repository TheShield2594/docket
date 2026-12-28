CREATE TABLE "team_mail_snippets" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"title" text NOT NULL,
	"shortcut" text DEFAULT '' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD COLUMN "send_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "remind_if_no_reply_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "remind_if_no_reply_set_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mailboxes" ADD COLUMN "signature" text;--> statement-breakpoint
CREATE INDEX "team_mail_snippets_workspace_idx" ON "team_mail_snippets" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "team_mail_snippets_owner_idx" ON "team_mail_snippets" USING btree ("workspace_id","owner_id");--> statement-breakpoint
CREATE INDEX "team_mail_messages_send_idx" ON "team_mail_messages" USING btree ("send_at") WHERE "team_mail_messages"."send_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "team_mail_threads_followup_idx" ON "team_mail_threads" USING btree ("remind_if_no_reply_at") WHERE "team_mail_threads"."remind_if_no_reply_at" IS NOT NULL;