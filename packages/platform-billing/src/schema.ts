import { bigint, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

/** What each workspace has used. */
export const usage = pgTable(
  "billing_usage",
  {
    workspaceId: text("workspace_id").notNull(),
    /** Such as `docket.responses`. */
    metric: text("metric").notNull(),
    /** The month, `YYYY-MM` in UTC, for what's counted by the month. Empty for what's kept, such as bytes. */
    period: text("period").notNull(),
    used: bigint("used", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.metric, t.period] })],
);
