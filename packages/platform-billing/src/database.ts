import type { Database } from "@platform/db";
import { sql } from "drizzle-orm";
import { checkAmount, entitlementOf, type Billing, type UsageResult } from "./index";
import { usage } from "./schema";

export interface BillingOptions {
  db: Database;
  /** `"<moduleId>.<metric>"` → limit, for every workspace. A metric with no entry has no limit. */
  limits?: Record<string, number> | undefined;
  now?: (() => Date) | undefined;
}

/** What's kept is counted for as long as it's there. Anything else starts again each month. */
const isKept = (metric: string) => metric.endsWith("_bytes");

/** Keeps usage in the database, so that the web app and the worker count together, and a restart forgets nothing. */
export function createBilling({ db, limits = {}, now = () => new Date() }: BillingOptions): Billing {
  async function change(workspaceId: string, moduleId: string, metric: string, by: number, set = false): Promise<UsageResult> {
    const id = `${moduleId}.${metric}`;
    const [row] = await db
      .insert(usage)
      .values({ workspaceId, metric: id, period: isKept(metric) ? "" : now().toISOString().slice(0, 7), used: Math.max(0, by) })
      .onConflictDoUpdate({ target: [usage.workspaceId, usage.metric, usage.period], set: { used: set ? by : sql`greatest(0, ${usage.used} + ${by})` } })
      .returning({ used: usage.used });
    const { used } = row!;
    return { used, overLimit: limits[id] !== undefined && used > limits[id] };
  }

  return {
    getEntitlement: async (_workspaceId, moduleId) => entitlementOf(limits, moduleId),
    async recordUsage(workspaceId, moduleId, metric, amount = 1) {
      checkAmount(amount);
      return change(workspaceId, moduleId, metric, amount);
    },
    async releaseUsage(workspaceId, moduleId, metric, amount) {
      checkAmount(amount);
      return change(workspaceId, moduleId, metric, -amount);
    },
    async setUsage(workspaceId, moduleId, metric, amount) {
      checkAmount(amount);
      return change(workspaceId, moduleId, metric, amount, true);
    },
  };
}

/** Reads `PLAN_LIMITS`, such as `docket.responses=1000,docket.storage_bytes=5000000000`. */
export function limitsFromEnv(env: Record<string, string | undefined>): Record<string, number> {
  const parts = (env.PLAN_LIMITS ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return Object.fromEntries(
    parts.map((part) => {
      const [, metric, limit] = /^([a-z]+\.[a-z_]+)=(\d{1,15})$/.exec(part) ?? [];
      if (!metric) throw new Error(`PLAN_LIMITS: "${part}" should be like docket.responses=1000.`);
      return [metric, Number(limit)];
    }),
  );
}
