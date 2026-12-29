CREATE TABLE "team_assistant_prompts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"name" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_assistant_runs" ADD COLUMN "thread_id" text;--> statement-breakpoint
ALTER TABLE "team_assistant_runs" ADD COLUMN "about" jsonb;--> statement-breakpoint
ALTER TABLE "team_assistant_runs" ADD COLUMN "basis" text;--> statement-breakpoint
ALTER TABLE "team_assistant_runs" ADD COLUMN "used" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "team_assistant_prompts_idx" ON "team_assistant_prompts" USING btree ("workspace_id","owner_id");--> statement-breakpoint
CREATE INDEX "team_assistant_runs_thread_idx" ON "team_assistant_runs" USING btree ("thread_id");