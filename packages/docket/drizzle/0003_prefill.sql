CREATE TABLE "docket_prefill_keys" (
	"form_id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "docket_resume_tokens" ADD COLUMN "locked" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "docket_prefill_keys" ADD CONSTRAINT "docket_prefill_keys_form_id_docket_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."docket_forms"("id") ON DELETE cascade ON UPDATE no action;