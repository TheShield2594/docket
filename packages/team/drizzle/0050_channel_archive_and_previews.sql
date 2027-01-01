CREATE TABLE "team_link_previews" (
	"workspace_id" text NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"description" text DEFAULT '' NOT NULL,
	"site" text DEFAULT '' NOT NULL,
	"fetched_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "team_link_previews_workspace_id_url_pk" PRIMARY KEY("workspace_id","url")
);
--> statement-breakpoint
ALTER TABLE "team_channels" ADD COLUMN "archived_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_channels" ADD COLUMN "archived_by" text;--> statement-breakpoint
ALTER TABLE "team_messages" ADD COLUMN "previews" boolean DEFAULT true NOT NULL;