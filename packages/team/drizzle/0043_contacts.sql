CREATE TABLE "team_crm_fields" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"options" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_crm_fields_kind" CHECK ("team_crm_fields"."kind" IN ('contact', 'company'))
);
--> statement-breakpoint
CREATE TABLE "team_crm_views" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_crm_views_kind" CHECK ("team_crm_views"."kind" IN ('contact', 'company'))
);
--> statement-breakpoint
CREATE TABLE "team_merged_contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"into_id" text NOT NULL,
	"merged_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_companies" ADD COLUMN "tags" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_companies" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_companies" ADD COLUMN "follow_up_on" date;--> statement-breakpoint
ALTER TABLE "team_companies" ADD COLUMN "follow_up_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_companies" ADD COLUMN "follow_up_by" text;--> statement-breakpoint
ALTER TABLE "team_companies" ADD COLUMN "follow_up_given_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "other_emails" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "other_phones" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "website" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "social" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "search" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "tags" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "follow_up_on" date;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "follow_up_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "follow_up_by" text;--> statement-breakpoint
ALTER TABLE "team_contacts" ADD COLUMN "follow_up_given_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_merged_contacts" ADD CONSTRAINT "team_merged_contacts_into_id_team_contacts_id_fk" FOREIGN KEY ("into_id") REFERENCES "public"."team_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "team_crm_fields_name_key" ON "team_crm_fields" USING btree ("workspace_id","kind",lower("name"));--> statement-breakpoint
CREATE INDEX "team_crm_views_workspace_idx" ON "team_crm_views" USING btree ("workspace_id","kind");--> statement-breakpoint
CREATE INDEX "team_merged_contacts_into_idx" ON "team_merged_contacts" USING btree ("into_id");--> statement-breakpoint
CREATE INDEX "team_companies_follow_up_idx" ON "team_companies" USING btree ("follow_up_at") WHERE "team_companies"."follow_up_given_at" IS NULL;--> statement-breakpoint
CREATE INDEX "team_contacts_search" ON "team_contacts" USING gin ("search" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_contacts_other_emails_idx" ON "team_contacts" USING gin ("other_emails");--> statement-breakpoint
CREATE INDEX "team_contacts_follow_up_idx" ON "team_contacts" USING btree ("follow_up_at") WHERE "team_contacts"."follow_up_given_at" IS NULL;--> statement-breakpoint
UPDATE "team_contacts" SET "search" = "phone" WHERE "phone" <> '';
