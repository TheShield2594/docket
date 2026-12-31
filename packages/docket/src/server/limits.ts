/**
 * Rate limits and used challenges, kept in the database: they're shared by every server of the
 * platform, and outlast a restart. The keys are HMACs or IDs (see `visitorKey`), never an address.
 */
import type { Database } from "@platform/db";
import { lt, sql } from "drizzle-orm";
import { rateLimits } from "./db/schema";
import type { RateLimiter, ReplayGuard } from "./spam";

const HOUR = 3_600_000;

export interface SharedLimits {
  /** A limiter over a sliding hour. `name` keeps its keys apart from others'. */
  limiter(name: string): RateLimiter;
  guard: ReplayGuard;
}

export function createSharedLimits({ db, now = Date.now, windowMs = HOUR }: { db: () => Database; now?: () => number; windowMs?: number }): SharedLimits {
  const t = rateLimits;
  return {
    limiter: (name) => ({
      async hit(key, limit) {
        const at = now();
        if (limit < 1) return { allowed: false, retryAfterSeconds: Math.ceil(windowMs / 1000) };
        // In one statement, so that two servers counting at once can't both take the last turn.
        const recent = sql`ARRAY(SELECT h FROM unnest(${t.hits}) h WHERE h > ${at - windowMs}::float8 ORDER BY h)`;
        const allowed = sql`cardinality(${recent}) < ${limit}::int`;
        const [row] = await db()
          .insert(t)
          .values({ key: `${name}:${key}`, hits: [at], allowed: true, expiresAt: new Date(at + windowMs) })
          .onConflictDoUpdate({
            target: t.key,
            set: {
              hits: sql`CASE WHEN ${allowed} THEN ${recent} || ${at}::float8 ELSE ${recent} END`,
              allowed,
              expiresAt: sql`CASE WHEN ${allowed} THEN excluded.expires_at ELSE ${t.expiresAt} END`,
            },
          })
          .returning({ allowed: t.allowed, first: sql<number>`${t.hits}[1]` });
        return row!.allowed ? { allowed: true, retryAfterSeconds: 0 } : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((row!.first + windowMs - at) / 1000)) };
      },
    }),
    guard: {
      async claim(challenge, expiresAt) {
        const made = await db().insert(t).values({ key: `used:${challenge}`, hits: [], allowed: true, expiresAt: new Date(expiresAt) }).onConflictDoNothing().returning({ key: t.key });
        return made.length === 1;
      },
    },
  };
}

/** Rows that no longer say anything. Part of the clean-up. */
export async function forgetLimits(db: Database, now: Date): Promise<number> {
  return (await db.delete(rateLimits).where(lt(rateLimits.expiresAt, now))).rowCount ?? 0;
}
