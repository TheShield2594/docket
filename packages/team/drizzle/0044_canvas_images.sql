CREATE TABLE "team_canvas_images" (
	"id" text PRIMARY KEY NOT NULL,
	"canvas_id" text NOT NULL,
	"storage_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"unused_since" timestamp (3) with time zone DEFAULT now(),
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_canvas_images" ADD CONSTRAINT "team_canvas_images_canvas_id_team_notes_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."team_notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_canvas_images_canvas_idx" ON "team_canvas_images" USING btree ("canvas_id");--> statement-breakpoint
CREATE INDEX "team_canvas_images_unused_idx" ON "team_canvas_images" USING btree ("unused_since") WHERE "team_canvas_images"."unused_since" IS NOT NULL;