CREATE TABLE "docket_edit_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"response_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "docket_edit_tokens" ADD CONSTRAINT "docket_edit_tokens_response_id_docket_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."docket_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "docket_edit_tokens_response_idx" ON "docket_edit_tokens" USING btree ("response_id");--> statement-breakpoint
CREATE INDEX "docket_edit_tokens_expiry_idx" ON "docket_edit_tokens" USING btree ("expires_at");