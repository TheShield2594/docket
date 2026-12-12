CREATE TABLE "docket_files" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"form_id" text NOT NULL,
	"response_id" text,
	"field_id" text NOT NULL,
	"storage_key" text NOT NULL,
	"name" text NOT NULL,
	"size" integer NOT NULL,
	"mime_type" text NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_files_size" CHECK ("docket_files"."size" >= 0)
);
--> statement-breakpoint
CREATE TABLE "docket_form_versions" (
	"form_id" text NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"published_by" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_form_versions_form_id_version_pk" PRIMARY KEY("form_id","version"),
	CONSTRAINT "docket_form_versions_version_positive" CHECK ("docket_form_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "docket_forms" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"slug" text NOT NULL,
	"draft" jsonb NOT NULL,
	"draft_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_version" integer,
	"closed" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_forms_slug_format" CHECK ("docket_forms"."slug" ~ '^[a-z0-9](?:[a-z0-9-]{1,62}[a-z0-9])$'),
	CONSTRAINT "docket_forms_published_version_positive" CHECK ("docket_forms"."published_version" IS NULL OR "docket_forms"."published_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "docket_response_activity" (
	"id" text PRIMARY KEY NOT NULL,
	"response_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"type" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "docket_response_activity_actor" CHECK ("docket_response_activity"."actor_type" IN ('user', 'respondent', 'system'))
);
--> statement-breakpoint
CREATE TABLE "docket_response_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"response_id" text NOT NULL,
	"author_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	CONSTRAINT "docket_response_notes_body" CHECK (length("docket_response_notes"."body") BETWEEN 1 AND 10000)
);
--> statement-breakpoint
CREATE TABLE "docket_response_revisions" (
	"response_id" text NOT NULL,
	"revision" integer NOT NULL,
	"data" jsonb NOT NULL,
	"edited_by" text,
	"edited_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_response_revisions_response_id_revision_pk" PRIMARY KEY("response_id","revision")
);
--> statement-breakpoint
CREATE TABLE "docket_responses" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"form_id" text NOT NULL,
	"form_version" integer NOT NULL,
	"state" text NOT NULL,
	"status" text,
	"outcome" text,
	"outcome_reason" text,
	"closed_at" timestamp with time zone,
	"assignee_id" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"participants" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"last_saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_page_id" text,
	"prefilled_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"over_limit" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_responses_state" CHECK ("docket_responses"."state" IN ('partial', 'submitted')),
	CONSTRAINT "docket_responses_submitted_fields" CHECK (("docket_responses"."state" = 'partial' AND "docket_responses"."status" IS NULL AND "docket_responses"."submitted_at" IS NULL AND "docket_responses"."outcome" IS NULL AND "docket_responses"."closed_at" IS NULL)
       OR ("docket_responses"."state" = 'submitted' AND "docket_responses"."status" IS NOT NULL AND "docket_responses"."submitted_at" IS NOT NULL)),
	CONSTRAINT "docket_responses_reason_needs_outcome" CHECK ("docket_responses"."outcome_reason" IS NULL OR "docket_responses"."outcome" IS NOT NULL),
	CONSTRAINT "docket_responses_revision_positive" CHECK ("docket_responses"."revision" >= 1),
	CONSTRAINT "docket_responses_data_object" CHECK (jsonb_typeof("docket_responses"."data") = 'object')
);
--> statement-breakpoint
CREATE TABLE "docket_resume_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"response_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "docket_files" ADD CONSTRAINT "docket_files_form_id_docket_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."docket_forms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_files" ADD CONSTRAINT "docket_files_response_id_docket_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."docket_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_form_versions" ADD CONSTRAINT "docket_form_versions_form_id_docket_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."docket_forms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_response_activity" ADD CONSTRAINT "docket_response_activity_response_id_docket_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."docket_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_response_notes" ADD CONSTRAINT "docket_response_notes_response_id_docket_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."docket_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_response_revisions" ADD CONSTRAINT "docket_response_revisions_response_id_docket_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."docket_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_responses" ADD CONSTRAINT "docket_responses_form_version_fk" FOREIGN KEY ("form_id","form_version") REFERENCES "public"."docket_form_versions"("form_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_resume_tokens" ADD CONSTRAINT "docket_resume_tokens_response_id_docket_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."docket_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "docket_files_storage_key" ON "docket_files" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "docket_files_response_idx" ON "docket_files" USING btree ("response_id");--> statement-breakpoint
CREATE INDEX "docket_files_orphan_idx" ON "docket_files" USING btree ("created_at") WHERE "docket_files"."response_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "docket_forms_slug_key" ON "docket_forms" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "docket_forms_workspace_idx" ON "docket_forms" USING btree ("workspace_id","updated_at");--> statement-breakpoint
CREATE INDEX "docket_response_activity_response_idx" ON "docket_response_activity" USING btree ("response_id","at");--> statement-breakpoint
CREATE INDEX "docket_response_notes_response_idx" ON "docket_response_notes" USING btree ("response_id","created_at");--> statement-breakpoint
CREATE INDEX "docket_responses_inbox_idx" ON "docket_responses" USING btree ("form_id","submitted_at" DESC NULLS LAST) WHERE "docket_responses"."state" = 'submitted';--> statement-breakpoint
CREATE INDEX "docket_responses_status_idx" ON "docket_responses" USING btree ("form_id","status","outcome","closed_at");--> statement-breakpoint
CREATE INDEX "docket_responses_assignee_idx" ON "docket_responses" USING btree ("workspace_id","assignee_id");--> statement-breakpoint
CREATE INDEX "docket_responses_partial_idx" ON "docket_responses" USING btree ("last_saved_at") WHERE "docket_responses"."state" = 'partial';--> statement-breakpoint
CREATE INDEX "docket_resume_tokens_response_idx" ON "docket_resume_tokens" USING btree ("response_id");--> statement-breakpoint
CREATE INDEX "docket_resume_tokens_expiry_idx" ON "docket_resume_tokens" USING btree ("expires_at");