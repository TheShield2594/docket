ALTER TABLE "team_mail_attachments" ALTER COLUMN "message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_attachments" ADD COLUMN "uploaded_by" text;--> statement-breakpoint
ALTER TABLE "team_mail_attachments" ADD COLUMN "created_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "team_mail_attachments_unsent_idx" ON "team_mail_attachments" USING btree ("created_at") WHERE "team_mail_attachments"."message_id" IS NULL;--> statement-breakpoint
ALTER TABLE "team_mail_attachments" ADD CONSTRAINT "team_mail_attachments_owner" CHECK ("team_mail_attachments"."message_id" IS NOT NULL OR "team_mail_attachments"."uploaded_by" IS NOT NULL);