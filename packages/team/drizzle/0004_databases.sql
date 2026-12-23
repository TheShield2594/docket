CREATE TABLE "team_databases" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_rows" (
	"id" text PRIMARY KEY NOT NULL,
	"database_id" text NOT NULL,
	"number" integer NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"search" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_views" (
	"id" text PRIMARY KEY NOT NULL,
	"database_id" text NOT NULL,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_rows" ADD CONSTRAINT "team_rows_database_id_team_databases_id_fk" FOREIGN KEY ("database_id") REFERENCES "public"."team_databases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_views" ADD CONSTRAINT "team_views_database_id_team_databases_id_fk" FOREIGN KEY ("database_id") REFERENCES "public"."team_databases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_databases_workspace_idx" ON "team_databases" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_rows_number_key" ON "team_rows" USING btree ("database_id","number");--> statement-breakpoint
CREATE INDEX "team_views_database_idx" ON "team_views" USING btree ("database_id");