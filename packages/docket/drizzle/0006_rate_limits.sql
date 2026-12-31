CREATE TABLE "docket_rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"hits" double precision[] NOT NULL,
	"allowed" boolean NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "docket_rate_limits_expiry_idx" ON "docket_rate_limits" USING btree ("expires_at");