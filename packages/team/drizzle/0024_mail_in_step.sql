CREATE TABLE "team_mail_copies" (
	"mailbox_id" text NOT NULL,
	"place" text NOT NULL,
	"uid" bigint NOT NULL,
	"message_id" text,
	"seen" boolean NOT NULL,
	"flagged" boolean NOT NULL,
	"arrived_at" timestamp (3) with time zone NOT NULL,
	"passed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "team_mail_copies_mailbox_id_place_uid_pk" PRIMARY KEY("mailbox_id","place","uid")
);
--> statement-breakpoint
CREATE TABLE "team_mail_folders" (
	"mailbox_id" text NOT NULL,
	"place" text NOT NULL,
	"path" text NOT NULL,
	"uid_validity" text NOT NULL,
	"first_uid" bigint NOT NULL,
	"key" text,
	"modseq" text,
	CONSTRAINT "team_mail_folders_mailbox_id_place_pk" PRIMARY KEY("mailbox_id","place")
);
--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD COLUMN "there_place" text;--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD COLUMN "there_seen" boolean;--> statement-breakpoint
ALTER TABLE "team_mail_messages" ADD COLUMN "there_flagged" boolean;--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "changes_done_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mailboxes" ADD COLUMN "settled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_mail_copies" ADD CONSTRAINT "team_mail_copies_folder_fk" FOREIGN KEY ("mailbox_id","place") REFERENCES "public"."team_mail_folders"("mailbox_id","place") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_folders" ADD CONSTRAINT "team_mail_folders_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_mail_copies_message_idx" ON "team_mail_copies" USING btree ("mailbox_id","message_id");