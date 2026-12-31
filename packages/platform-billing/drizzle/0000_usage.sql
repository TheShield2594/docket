CREATE TABLE "billing_usage" (
	"workspace_id" text NOT NULL,
	"metric" text NOT NULL,
	"period" text NOT NULL,
	"used" bigint NOT NULL,
	CONSTRAINT "billing_usage_workspace_id_metric_period_pk" PRIMARY KEY("workspace_id","metric","period")
);
