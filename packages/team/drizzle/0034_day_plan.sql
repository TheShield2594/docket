CREATE TABLE "team_day_notes" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"day" date NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"planned_at" timestamp (3) with time zone,
	"reviewed_at" timestamp (3) with time zone,
	CONSTRAINT "team_day_notes_workspace_id_user_id_day_pk" PRIMARY KEY("workspace_id","user_id","day")
);
--> statement-breakpoint
CREATE TABLE "team_day_plans" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"planned_on" date NOT NULL,
	"planned_order" integer NOT NULL,
	"evening" boolean DEFAULT false NOT NULL,
	"block_id" text,
	CONSTRAINT "team_day_plans_workspace_id_user_id_kind_entity_id_pk" PRIMARY KEY("workspace_id","user_id","kind","entity_id")
);
--> statement-breakpoint
ALTER TABLE "team_day_plans" ADD CONSTRAINT "team_day_plans_block_id_team_events_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."team_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_day_plans_day_idx" ON "team_day_plans" USING btree ("workspace_id","user_id","planned_on");--> statement-breakpoint
CREATE INDEX "team_day_plans_block_idx" ON "team_day_plans" USING btree ("block_id");