CREATE TABLE "team_favourites" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_favourites_workspace_id_user_id_kind_entity_id_pk" PRIMARY KEY("workspace_id","user_id","kind","entity_id")
);
--> statement-breakpoint
ALTER TABLE "team_databases" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_databases" ADD COLUMN "deleted_by" text;--> statement-breakpoint
ALTER TABLE "team_notes" ADD COLUMN "parent_id" text;--> statement-breakpoint
ALTER TABLE "team_notes" ADD COLUMN "is_template" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_notes" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_notes" ADD COLUMN "deleted_by" text;--> statement-breakpoint
ALTER TABLE "team_notes" ADD COLUMN "deleted_with" text;--> statement-breakpoint
ALTER TABLE "team_rows" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_rows" ADD COLUMN "deleted_by" text;--> statement-breakpoint
ALTER TABLE "team_notes" ADD CONSTRAINT "team_notes_parent_id_team_notes_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."team_notes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_databases_deleted_idx" ON "team_databases" USING btree ("deleted_at") WHERE "team_databases"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "team_notes_parent_idx" ON "team_notes" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "team_notes_deleted_idx" ON "team_notes" USING btree ("deleted_at") WHERE "team_notes"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "team_rows_deleted_idx" ON "team_rows" USING btree ("deleted_at") WHERE "team_rows"."deleted_at" IS NOT NULL;