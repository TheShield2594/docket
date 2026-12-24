CREATE TABLE "team_mail_labels" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_id" text,
	"name" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_mail_originals" (
	"message_id" text PRIMARY KEY NOT NULL,
	"html" text NOT NULL,
	"rich" boolean NOT NULL,
	"remote" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_mail_thread_labels" (
	"thread_id" text NOT NULL,
	"label_id" text NOT NULL,
	CONSTRAINT "team_mail_thread_labels_thread_id_label_id_pk" PRIMARY KEY("thread_id","label_id")
);
--> statement-breakpoint
ALTER TABLE "team_mail_attachments" ADD COLUMN "content_id" text;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "snoozed_until" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "snoozed_by" text;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "woke_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mail_originals" ADD CONSTRAINT "team_mail_originals_message_id_team_mail_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."team_mail_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_thread_labels" ADD CONSTRAINT "team_mail_thread_labels_thread_id_team_mail_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."team_mail_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_thread_labels" ADD CONSTRAINT "team_mail_thread_labels_label_id_team_mail_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."team_mail_labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_mail_labels_own_key" ON "team_mail_labels" USING btree ("workspace_id","owner_id",lower("name")) WHERE "team_mail_labels"."owner_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "team_mail_labels_shared_key" ON "team_mail_labels" USING btree ("workspace_id",lower("name")) WHERE "team_mail_labels"."owner_id" IS NULL;--> statement-breakpoint
CREATE INDEX "team_mail_thread_labels_label_idx" ON "team_mail_thread_labels" USING btree ("label_id");--> statement-breakpoint
CREATE INDEX "team_mail_threads_snoozed_idx" ON "team_mail_threads" USING btree ("snoozed_until") WHERE "team_mail_threads"."snoozed_until" IS NOT NULL;