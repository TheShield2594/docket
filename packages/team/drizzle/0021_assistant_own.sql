CREATE TABLE "team_assistant_own" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"secret" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_assistant_own_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "team_assistant" ALTER COLUMN "provider" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "team_assistant" ADD COLUMN "people" jsonb DEFAULT '[]'::jsonb NOT NULL;