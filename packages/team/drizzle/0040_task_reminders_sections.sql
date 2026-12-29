CREATE TABLE "team_labelled_tasks" (
	"task_id" text NOT NULL,
	"label_id" text NOT NULL,
	CONSTRAINT "team_labelled_tasks_task_id_label_id_pk" PRIMARY KEY("task_id","label_id")
);
--> statement-breakpoint
CREATE TABLE "team_task_focus" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"task_id" text NOT NULL,
	"user_id" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"minutes" integer NOT NULL,
	"ended_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "team_task_labels" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_task_reminders" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"task_id" text NOT NULL,
	"user_id" text,
	"before" integer,
	"remind_at" timestamp (3) with time zone,
	"given_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_task_reminders_kind" CHECK (("team_task_reminders"."user_id" IS NULL) = ("team_task_reminders"."before" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "team_task_sections" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"position" double precision NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_tasks" ADD COLUMN "section_id" text;--> statement-breakpoint
ALTER TABLE "team_tasks" ADD COLUMN "position" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "team_tasks" SET "position" = "number"::double precision * 1024;--> statement-breakpoint
ALTER TABLE "team_tasks" ADD COLUMN "due_time" text;--> statement-breakpoint
ALTER TABLE "team_tasks" ADD COLUMN "due_tz" text;--> statement-breakpoint
ALTER TABLE "team_labelled_tasks" ADD CONSTRAINT "team_labelled_tasks_task_id_team_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."team_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_labelled_tasks" ADD CONSTRAINT "team_labelled_tasks_label_id_team_task_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."team_task_labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_task_focus" ADD CONSTRAINT "team_task_focus_task_id_team_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."team_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_task_reminders" ADD CONSTRAINT "team_task_reminders_task_id_team_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."team_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_task_sections" ADD CONSTRAINT "team_task_sections_project_id_team_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."team_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_labelled_tasks_label_idx" ON "team_labelled_tasks" USING btree ("label_id");--> statement-breakpoint
CREATE INDEX "team_task_focus_task_idx" ON "team_task_focus" USING btree ("task_id","user_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "team_task_focus_open_key" ON "team_task_focus" USING btree ("workspace_id","user_id") WHERE "team_task_focus"."ended_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "team_task_labels_name_key" ON "team_task_labels" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "team_task_reminders_before_key" ON "team_task_reminders" USING btree ("task_id","before") WHERE "team_task_reminders"."user_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "team_task_reminders_own_key" ON "team_task_reminders" USING btree ("task_id","user_id") WHERE "team_task_reminders"."user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "team_task_reminders_due_idx" ON "team_task_reminders" USING btree ("remind_at") WHERE "team_task_reminders"."given_at" IS NULL;--> statement-breakpoint
CREATE INDEX "team_task_sections_project_idx" ON "team_task_sections" USING btree ("project_id","position");--> statement-breakpoint
ALTER TABLE "team_tasks" ADD CONSTRAINT "team_tasks_section_id_team_task_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."team_task_sections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_tasks_position_idx" ON "team_tasks" USING btree ("workspace_id","position");--> statement-breakpoint
CREATE INDEX "team_tasks_section_idx" ON "team_tasks" USING btree ("section_id");