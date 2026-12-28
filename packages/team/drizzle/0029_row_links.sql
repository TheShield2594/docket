CREATE TABLE "team_row_links" (
	"relation" text NOT NULL,
	"a" text NOT NULL,
	"b" text NOT NULL,
	"number" bigserial NOT NULL,
	CONSTRAINT "team_row_links_relation_a_b_pk" PRIMARY KEY("relation","a","b")
);
--> statement-breakpoint
ALTER TABLE "team_row_links" ADD CONSTRAINT "team_row_links_a_team_rows_id_fk" FOREIGN KEY ("a") REFERENCES "public"."team_rows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_row_links" ADD CONSTRAINT "team_row_links_b_team_rows_id_fk" FOREIGN KEY ("b") REFERENCES "public"."team_rows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_row_links_a_idx" ON "team_row_links" USING btree ("a");--> statement-breakpoint
CREATE INDEX "team_row_links_b_idx" ON "team_row_links" USING btree ("b");