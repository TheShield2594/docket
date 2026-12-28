CREATE TABLE "team_access" (
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"user_id" text NOT NULL,
	"can_edit" boolean NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_access_kind_entity_id_user_id_pk" PRIMARY KEY("kind","entity_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_published" (
	"id" text PRIMARY KEY NOT NULL,
	"note_id" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_published_note_id_unique" UNIQUE("note_id")
);
--> statement-breakpoint
ALTER TABLE "team_databases" ADD COLUMN "everyone" text DEFAULT 'edit' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_files" ADD COLUMN "database_id" text;--> statement-breakpoint
ALTER TABLE "team_published" ADD CONSTRAINT "team_published_note_id_team_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."team_notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_access_user_idx" ON "team_access" USING btree ("workspace_id","user_id");--> statement-breakpoint
ALTER TABLE "team_files" ADD CONSTRAINT "team_files_database_id_team_databases_id_fk" FOREIGN KEY ("database_id") REFERENCES "public"."team_databases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_files_database_idx" ON "team_files" USING btree ("database_id");