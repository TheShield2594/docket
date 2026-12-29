CREATE TABLE "team_file_opens" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"file_id" text NOT NULL,
	"opened_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_file_opens_user_id_file_id_pk" PRIMARY KEY("user_id","file_id")
);
--> statement-breakpoint
CREATE TABLE "team_file_texts" (
	"file_id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_files" ADD COLUMN "read_version" integer;--> statement-breakpoint
ALTER TABLE "team_files" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_files" ADD COLUMN "deleted_by" text;--> statement-breakpoint
ALTER TABLE "team_files" ADD COLUMN "deleted_with" text;--> statement-breakpoint
ALTER TABLE "team_folders" ADD COLUMN "deleted_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "team_folders" ADD COLUMN "deleted_by" text;--> statement-breakpoint
ALTER TABLE "team_folders" ADD COLUMN "deleted_with" text;--> statement-breakpoint
ALTER TABLE "team_file_opens" ADD CONSTRAINT "team_file_opens_file_id_team_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."team_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_file_texts" ADD CONSTRAINT "team_file_texts_file_id_team_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."team_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_file_opens_recent_idx" ON "team_file_opens" USING btree ("workspace_id","user_id","opened_at");--> statement-breakpoint
CREATE INDEX "team_file_texts_search" ON "team_file_texts" USING gin ("text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_files_deleted_idx" ON "team_files" USING btree ("deleted_at") WHERE "team_files"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "team_files_unread_idx" ON "team_files" USING btree ("updated_at") WHERE "team_files"."read_version" IS DISTINCT FROM "team_files"."version";--> statement-breakpoint
CREATE INDEX "team_folders_deleted_idx" ON "team_folders" USING btree ("deleted_at") WHERE "team_folders"."deleted_at" IS NOT NULL;