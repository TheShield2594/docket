ALTER TABLE "team_files" ADD COLUMN "task_id" text;--> statement-breakpoint
ALTER TABLE "team_notice_settings" ADD COLUMN "due_hour" integer;--> statement-breakpoint
ALTER TABLE "team_notice_settings" ADD COLUMN "due_day" date;--> statement-breakpoint
ALTER TABLE "team_tasks" ADD COLUMN "is_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_files" ADD CONSTRAINT "team_files_task_id_team_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."team_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_files_task_idx" ON "team_files" USING btree ("task_id");