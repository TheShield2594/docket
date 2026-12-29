ALTER TABLE "team_comments" ADD COLUMN "parent_id" text;--> statement-breakpoint
ALTER TABLE "team_comments" ADD COLUMN "anchor" jsonb;--> statement-breakpoint
ALTER TABLE "team_comments" ADD COLUMN "edited_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_comments" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_comments" ADD COLUMN "resolved_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_comments" ADD COLUMN "resolved_by" text;--> statement-breakpoint
ALTER TABLE "team_notes" ADD COLUMN "icon" text;--> statement-breakpoint
ALTER TABLE "team_notes" ADD COLUMN "cover" text;--> statement-breakpoint
ALTER TABLE "team_comments" ADD CONSTRAINT "team_comments_parent_id_team_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."team_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_comments_parent_idx" ON "team_comments" USING btree ("parent_id");