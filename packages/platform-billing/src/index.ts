/**
 * @platform/billing: plan entitlements and usage.
 *
 * Rule for every module: billing never blocks work. When usage passes a limit,
 * `recordUsage` says so; the module still saves what it was given and tells
 * the workspace owner. Nothing is hidden behind a limit.
 *
 * STAND-IN: `createMemoryBilling` keeps usage in memory and defaults to
 * "active, no limits". Limits can be set to try the over-limit path.
 */

export interface Entitlement {
  active: boolean;
  /** metric → limit for the current period. A metric with no entry has no limit. */
  limits: Record<string, number>;
}

export interface UsageResult {
  /** Usage for the period after this report. */
  used: number;
  /** True once usage is past the limit. Report it; never refuse the work. */
  overLimit: boolean;
}

export interface Billing {
  getEntitlement(workspaceId: string, moduleId: string): Promise<Entitlement>;
  recordUsage(workspaceId: string, moduleId: string, metric: string, amount?: number): Promise<UsageResult>;
  /** Takes back usage that's no longer there, such as deleted files. Never goes below zero. */
  releaseUsage(workspaceId: string, moduleId: string, metric: string, amount: number): Promise<UsageResult>;
}

export interface MemoryBillingOptions {
  /** `"<moduleId>.<metric>"` → limit, applied to every workspace. Default: none. */
  limits?: Record<string, number>;
}

export function createMemoryBilling(options: MemoryBillingOptions = {}): Billing {
  const limits = options.limits ?? {};
  const usage = new Map<string, number>();

  function change(workspaceId: string, moduleId: string, metric: string, by: number): UsageResult {
    const key = `${workspaceId}/${moduleId}.${metric}`;
    const used = Math.max(0, (usage.get(key) ?? 0) + by);
    usage.set(key, used);
    const limit = limits[`${moduleId}.${metric}`];
    return { used, overLimit: limit !== undefined && used > limit };
  }
  const check = (amount: number) => {
    if (!Number.isFinite(amount) || amount < 0) throw new Error("Usage amount must be a non-negative number.");
  };

  return {
    async getEntitlement(_workspaceId, moduleId) {
      const prefix = `${moduleId}.`;
      const own = Object.entries(limits)
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, limit]) => [key.slice(prefix.length), limit] as const);
      return { active: true, limits: Object.fromEntries(own) };
    },

    async recordUsage(workspaceId, moduleId, metric, amount = 1) {
      check(amount);
      return change(workspaceId, moduleId, metric, amount);
    },

    async releaseUsage(workspaceId, moduleId, metric, amount) {
      check(amount);
      return change(workspaceId, moduleId, metric, -amount);
    },
  };
}
