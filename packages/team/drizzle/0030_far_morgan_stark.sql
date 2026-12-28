ALTER TABLE "team_notifications" ADD COLUMN "snoozed_until_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_tasks" ADD COLUMN "parent_task_id" text;--> statement-breakpoint
ALTER TABLE "team_tasks" ADD COLUMN "repeat_rule" text;--> statement-breakpoint
ALTER TABLE "team_tasks" ADD CONSTRAINT "team_tasks_parent_task_id_team_tasks_id_fk" FOREIGN KEY ("parent_task_id") REFERENCES "public"."team_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_notifications_snoozed_idx" ON "team_notifications" USING btree ("workspace_id","user_id","snoozed_until_at");--> statement-breakpoint
CREATE INDEX "team_tasks_parent_idx" ON "team_tasks" USING btree ("workspace_id","parent_task_id");