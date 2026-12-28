CREATE TABLE "team_mail_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"mailbox_id" text,
	"from" text DEFAULT '' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"label_id" text,
	"archive" boolean DEFAULT false NOT NULL,
	"read" boolean DEFAULT false NOT NULL,
	"add_label_id" text,
	"assignee_id" text,
	"snooze" text,
	"block" boolean DEFAULT false NOT NULL,
	"tz" text DEFAULT 'UTC' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_mail_searches" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"q" text NOT NULL,
	"view" text DEFAULT 'all' NOT NULL,
	"mailbox_id" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_mail_threads" ADD COLUMN "muted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_mail_rules" ADD CONSTRAINT "team_mail_rules_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_rules" ADD CONSTRAINT "team_mail_rules_label_id_team_mail_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."team_mail_labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_rules" ADD CONSTRAINT "team_mail_rules_add_label_id_team_mail_labels_id_fk" FOREIGN KEY ("add_label_id") REFERENCES "public"."team_mail_labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_mail_searches" ADD CONSTRAINT "team_mail_searches_mailbox_id_team_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."team_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_mail_rules_owner_idx" ON "team_mail_rules" USING btree ("workspace_id","owner_id");--> statement-breakpoint
CREATE INDEX "team_mail_rules_box_idx" ON "team_mail_rules" USING btree ("mailbox_id");--> statement-breakpoint
CREATE INDEX "team_mail_searches_owner_idx" ON "team_mail_searches" USING btree ("workspace_id","owner_id");