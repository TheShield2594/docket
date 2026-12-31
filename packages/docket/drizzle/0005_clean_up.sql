CREATE TABLE "docket_job_runs" (
	"name" text PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"error" text,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "docket_retention_log" (
	"form_id" text NOT NULL,
	"day" date NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "docket_retention_log_form_id_day_pk" PRIMARY KEY("form_id","day")
);
--> statement-breakpoint
ALTER TABLE "docket_retention_log" ADD CONSTRAINT "docket_retention_log_form_id_docket_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."docket_forms"("id") ON DELETE cascade ON UPDATE no action;