CREATE TABLE "team_assistant_accounts" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"host_id" text NOT NULL,
	"subject" text NOT NULL,
	"email" text NOT NULL,
	"secret" text,
	"expires_at" timestamp (3) with time zone,
	CONSTRAINT "team_assistant_accounts_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
