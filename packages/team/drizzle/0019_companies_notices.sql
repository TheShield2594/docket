CREATE TABLE "team_companies" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"domain" text,
	"stage" text DEFAULT 'lead' NOT NULL,
	"owner_id" text,
	"about" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_companies_stage" CHECK ("team_companies"."stage" IN ('lead', 'talking', 'active', 'past'))
);
--> statement-breakpoint
CREATE TABLE "team_mutes" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_mutes_workspace_id_user_id_kind_entity_id_pk" PRIMARY KEY("workspace_id","user_id","kind","entity_id")
);
--> statement-breakpoint
CREATE TABLE "team_notice_settings" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kinds" jsonb NOT NULL,
	"details" boolean DEFAULT false NOT NULL,
	"tz" text NOT NULL,
	"quiet_from" integer,
	"quiet_to" integer,
	"digest" boolean DEFAULT false NOT NULL,
	"digest_hour" integer DEFAULT 8 NOT NULL,
	"digest_day" date,
	"digested_at" timestamp (3) with time zone,
	"digest_held_until" timestamp (3) with time zone,
	CONSTRAINT "team_notice_settings_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id"),
	CONSTRAINT "team_notice_settings_quiet" CHECK (("team_notice_settings"."quiet_from" IS NULL) = ("team_notice_settings"."quiet_to" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "team_push_devices" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"label" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_notifications" ADD COLUMN "push_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_notifications" ADD COLUMN "push_to" text[];--> statement-breakpoint
CREATE UNIQUE INDEX "team_companies_domain_key" ON "team_companies" USING btree ("workspace_id","domain");--> statement-breakpoint
CREATE INDEX "team_companies_name_search" ON "team_companies" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_companies_domain_search" ON "team_companies" USING gin ("domain" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "team_push_devices_endpoint_key" ON "team_push_devices" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "team_push_devices_user_idx" ON "team_push_devices" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "team_mail_messages_people_search" ON "team_mail_messages" USING gin ((jsonb_path_query_array("sender" || "recipients" || "cc", '$[*].address')::text) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_notifications_push_idx" ON "team_notifications" USING btree ("push_at") WHERE "team_notifications"."push_at" IS NOT NULL;