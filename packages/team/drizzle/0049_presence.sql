CREATE TABLE "team_presence" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"seen_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "team_presence_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
