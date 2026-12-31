ALTER TABLE "docket_responses" ADD COLUMN "stage_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "docket_responses" ADD COLUMN "summary" text;--> statement-breakpoint
CREATE INDEX "docket_responses_waiting_idx" ON "docket_responses" USING btree ("workspace_id","stage_changed_at") WHERE "docket_responses"."state" = 'submitted' AND "docket_responses"."closed_at" IS NULL AND "docket_responses"."outcome" IS NULL;--> statement-breakpoint
UPDATE "docket_responses" r SET "stage_changed_at" = coalesce((SELECT max(a."at") FROM "docket_response_activity" a WHERE a."response_id" = r."id" AND a."type" IN ('submitted', 'status_changed')), r."submitted_at") WHERE r."state" = 'submitted';
