CREATE TABLE "team_mail_drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"mailbox_id" text NOT NULL,
	"author_id" text NOT NULL,
	"thread_id" text,
	"forward_of" text,
	"recipients" text DEFAULT '' NOT NULL,
	"cc" text DEFAULT '' NOT NULL,
	"bcc" text DEFAULT '' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"rev" text NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_mail_attachments" ADD COLUMN "draft_id" text;--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD COLUMN "bcc" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD COLUMN "reply_to" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_drafts" ADD CONSTRAINT "team_mail_drafts_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_drafts" ADD CONSTRAINT "team_mail_drafts_thread_id_team_mail_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."team_mail_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_drafts" ADD CONSTRAINT "team_mail_drafts_forward_of_team_mail_messages_id_fk" FOREIGN KEY ("forward_of") REFERENCES "public"."team_mail_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_mail_drafts_list_idx" ON "team_mail_drafts" USING btree ("workspace_id","author_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "team_mail_drafts_reply_key" ON "team_mail_drafts" USING btree ("thread_id","author_id") WHERE "team_mail_drafts"."thread_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "team_mail_drafts_forward_key" ON "team_mail_drafts" USING btree ("forward_of","author_id") WHERE "team_mail_drafts"."forward_of" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_attachments" ADD CONSTRAINT "team_mail_attachments_draft_id_team_mail_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."team_mail_drafts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_mail_attachments_draft_idx" ON "team_mail_attachments" USING btree ("draft_id") WHERE "team_mail_attachments"."draft_id" IS NOT NULL;