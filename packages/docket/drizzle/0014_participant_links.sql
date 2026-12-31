CREATE TABLE "docket_participant_links" (
	"response_id" text NOT NULL,
	"participant_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"draft" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_page_id" text,
	"last_field_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docket_participant_links_response_id_participant_id_pk" PRIMARY KEY("response_id","participant_id")
);
--> statement-breakpoint
ALTER TABLE "docket_participant_links" ADD CONSTRAINT "docket_participant_links_response_id_docket_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."docket_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "docket_participant_links_token_key" ON "docket_participant_links" USING btree ("token_hash");