CREATE TABLE "docket_form_watchers" (
	"form_id" text NOT NULL,
	"user_id" text NOT NULL,
	"mode" text NOT NULL,
	"summarised_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_form_watchers_form_id_user_id_pk" PRIMARY KEY("form_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "docket_limit_mail_off" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_limit_mail_off_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "docket_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"form_id" text,
	"response_id" text,
	"user_id" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_outbox_for" CHECK (("docket_outbox"."kind" = 'receipt') = ("docket_outbox"."user_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "docket_form_watchers" ADD CONSTRAINT "docket_form_watchers_form_id_docket_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."docket_forms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_outbox" ADD CONSTRAINT "docket_outbox_form_id_docket_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."docket_forms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_outbox" ADD CONSTRAINT "docket_outbox_response_id_docket_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."docket_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "docket_outbox_dedupe_key" ON "docket_outbox" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "docket_outbox_due_idx" ON "docket_outbox" USING btree ("next_attempt_at") WHERE "docket_outbox"."state" IN ('queued', 'sending');--> statement-breakpoint
CREATE INDEX "docket_outbox_response_idx" ON "docket_outbox" USING btree ("response_id");--> statement-breakpoint
CREATE INDEX "docket_outbox_form_idx" ON "docket_outbox" USING btree ("form_id");