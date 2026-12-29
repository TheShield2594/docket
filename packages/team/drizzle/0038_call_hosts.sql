CREATE TABLE "team_call_people" (
	"call_id" text NOT NULL,
	"user_id" text NOT NULL,
	"state" text NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_call_people_call_id_user_id_pk" PRIMARY KEY("call_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "team_calendar_prefs" ADD COLUMN "call_links" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calls" ADD COLUMN "host_id" text;--> statement-breakpoint
ALTER TABLE "team_calls" ADD COLUMN "lobby" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_calls" ADD COLUMN "locked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "team_call_people" ADD CONSTRAINT "team_call_people_call_id_team_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."team_calls"("id") ON DELETE cascade ON UPDATE no action;