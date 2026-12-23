CREATE TABLE "team_assistant_drafts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"run_id" text,
	"user_id" text NOT NULL,
	"action" text NOT NULL,
	"args" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp (3) with time zone,
	"made_kind" text,
	"made_id" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_assistant_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"question" text NOT NULL,
	"tz" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"answer" text DEFAULT '' NOT NULL,
	"problem" text,
	"sent" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sent_to" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_assistant" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"provider" text NOT NULL,
	"base_url" text,
	"model" text NOT NULL,
	"secret" text,
	"exclude_mail" boolean DEFAULT true NOT NULL,
	"exclude_private" boolean DEFAULT true NOT NULL,
	"exclude_responses" boolean DEFAULT true NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_assistant_drafts" ADD CONSTRAINT "team_assistant_drafts_run_id_team_assistant_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."team_assistant_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_assistant_drafts_run_idx" ON "team_assistant_drafts" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE INDEX "team_assistant_drafts_made_idx" ON "team_assistant_drafts" USING btree ("workspace_id","made_kind","made_id");--> statement-breakpoint
CREATE INDEX "team_assistant_runs_list_idx" ON "team_assistant_runs" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "team_assistant_runs_open_key" ON "team_assistant_runs" USING btree ("workspace_id","user_id") WHERE "team_assistant_runs"."status" IN ('waiting', 'running');