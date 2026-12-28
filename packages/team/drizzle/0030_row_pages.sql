ALTER TABLE "team_notes" ADD COLUMN "row_id" text;--> statement-breakpoint
ALTER TABLE "team_rows" ADD COLUMN "is_template" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_notes" ADD CONSTRAINT "team_notes_row_id_team_rows_id_fk" FOREIGN KEY ("row_id") REFERENCES "public"."team_rows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_notes" ADD CONSTRAINT "team_notes_row_id_unique" UNIQUE("row_id");