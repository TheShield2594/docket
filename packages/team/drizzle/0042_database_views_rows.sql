ALTER TABLE "team_databases" ADD COLUMN "templates" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_databases" ADD COLUMN "last_number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "team_rows" ADD COLUMN "updated_by" text;--> statement-breakpoint
ALTER TABLE "team_views" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "team_databases" d SET "last_number" = r.n FROM (SELECT "database_id", max("number") AS n FROM "team_rows" GROUP BY "database_id") r WHERE r."database_id" = d."id";--> statement-breakpoint
UPDATE "team_rows" SET "updated_by" = "created_by" WHERE "updated_at" = "created_at";
