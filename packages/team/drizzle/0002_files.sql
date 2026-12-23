CREATE TABLE "team_file_versions" (
	"file_id" text NOT NULL,
	"number" integer NOT NULL,
	"storage_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_file_versions_file_id_number_pk" PRIMARY KEY("file_id","number")
);
--> statement-breakpoint
CREATE TABLE "team_files" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"folder_id" text,
	"owner_id" text,
	"channel_id" text,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" integer NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_files_place" CHECK ("team_files"."channel_id" IS NULL OR ("team_files"."folder_id" IS NULL AND "team_files"."owner_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "team_folders" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"parent_id" text,
	"name" text NOT NULL,
	"owner_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_file_versions" ADD CONSTRAINT "team_file_versions_file_id_team_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."team_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_files" ADD CONSTRAINT "team_files_folder_id_team_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."team_folders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_files" ADD CONSTRAINT "team_files_channel_id_team_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."team_channels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_folders" ADD CONSTRAINT "team_folders_parent_id_team_folders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."team_folders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_files_folder_idx" ON "team_files" USING btree ("workspace_id","folder_id");--> statement-breakpoint
CREATE INDEX "team_files_channel_idx" ON "team_files" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "team_folders_parent_idx" ON "team_folders" USING btree ("workspace_id","parent_id");