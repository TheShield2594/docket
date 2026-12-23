CREATE TABLE "team_file_leftovers" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_files" ADD COLUMN "note_id" text;--> statement-breakpoint
ALTER TABLE "team_files" ADD CONSTRAINT "team_files_note_id_team_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."team_notes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_files_note_idx" ON "team_files" USING btree ("note_id");