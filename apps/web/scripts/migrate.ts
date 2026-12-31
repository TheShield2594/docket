/** Applies every module's pending migrations. Run on deploy: `pnpm --filter web db:migrate`. */
import { billingMigrations } from "@platform/billing/migrations";
import { connect, runMigrations } from "@platform/db";
import { docketMigrations } from "@platform/docket/migrations";
import { fillSummaries } from "@platform/docket/server";
import { teamMigrations } from "@platform/team/migrations";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL isn't set.");
  process.exit(1);
}
const h = connect({ url, max: 1 });
try {
  await runMigrations(h.db, [billingMigrations, docketMigrations, teamMigrations]);
  await fillSummaries(h.db);
  console.log("Migrations are up to date.");
} finally {
  await h.close();
}
