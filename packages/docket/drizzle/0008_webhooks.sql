CREATE TABLE "docket_webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"webhook_id" text NOT NULL,
	"event" text NOT NULL,
	"response_id" text,
	"body" jsonb,
	"state" text DEFAULT 'queued' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"attempts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "docket_webhooks" (
	"id" text PRIMARY KEY NOT NULL,
	"form_id" text NOT NULL,
	"url" text NOT NULL,
	"secret" text NOT NULL,
	"events" text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"disabled_at" timestamp with time zone,
	"disabled_reason" text,
	"last_sent_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "docket_webhook_deliveries" ADD CONSTRAINT "docket_webhook_deliveries_webhook_id_docket_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."docket_webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docket_webhooks" ADD CONSTRAINT "docket_webhooks_form_id_docket_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."docket_forms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "docket_webhook_deliveries_due_idx" ON "docket_webhook_deliveries" USING btree ("next_attempt_at") WHERE "docket_webhook_deliveries"."state" IN ('queued', 'sending');--> statement-breakpoint
CREATE INDEX "docket_webhook_deliveries_webhook_idx" ON "docket_webhook_deliveries" USING btree ("webhook_id","created_at");--> statement-breakpoint
CREATE INDEX "docket_webhook_deliveries_response_idx" ON "docket_webhook_deliveries" USING btree ("response_id");--> statement-breakpoint
CREATE INDEX "docket_webhook_deliveries_created_idx" ON "docket_webhook_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "docket_webhooks_form_idx" ON "docket_webhooks" USING btree ("form_id");