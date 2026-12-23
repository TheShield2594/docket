CREATE TABLE "team_shares" (
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"shared_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_shares_kind_entity_id_channel_id_pk" PRIMARY KEY("kind","entity_id","channel_id")
);
--> statement-breakpoint
ALTER TABLE "team_shares" ADD CONSTRAINT "team_shares_channel_id_team_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."team_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_shares_channel_idx" ON "team_shares" USING btree ("channel_id");