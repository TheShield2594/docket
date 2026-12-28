CREATE TABLE "team_inbox_rules" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"off_types" jsonb NOT NULL,
	"off_sources" jsonb NOT NULL,
	"pinned" jsonb NOT NULL,
	CONSTRAINT "team_inbox_rules_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
