CREATE TABLE "docket_form_stats" (
	"form_id" text NOT NULL,
	"version" integer NOT NULL,
	"day" date NOT NULL,
	"metric" text NOT NULL,
	"key" text DEFAULT '' NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "docket_form_stats_form_id_version_day_metric_key_pk" PRIMARY KEY("form_id","version","day","metric","key")
);
--> statement-breakpoint
ALTER TABLE "docket_form_stats" ADD CONSTRAINT "docket_form_stats_form_id_docket_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."docket_forms"("id") ON DELETE cascade ON UPDATE no action;