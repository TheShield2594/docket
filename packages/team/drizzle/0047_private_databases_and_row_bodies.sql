CREATE TABLE "team_row_bodies" (
	"row_id" text PRIMARY KEY NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_row_updates" (
	"row_id" text NOT NULL,
	"seq" integer NOT NULL,
	"data" "bytea" NOT NULL,
	CONSTRAINT "team_row_updates_row_id_seq_pk" PRIMARY KEY("row_id","seq")
);
--> statement-breakpoint
ALTER TABLE "team_databases" ADD COLUMN "is_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_row_bodies" ADD CONSTRAINT "team_row_bodies_row_id_team_rows_id_fk" FOREIGN KEY ("row_id") REFERENCES "public"."team_rows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_row_updates" ADD CONSTRAINT "team_row_updates_row_id_team_rows_id_fk" FOREIGN KEY ("row_id") REFERENCES "public"."team_rows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_row_bodies_text_idx" ON "team_row_bodies" USING gin ("text" gin_trgm_ops);