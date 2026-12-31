/**
 * Routine clean-up: what the forms' settings promise is deleted, and what nobody can reach any more.
 * The worker runs it every hour, and `db:cleanup` does from cron. Only one runs at a time, whoever asks.
 */
import type { Billing } from "@platform/billing";
import type { Database } from "@platform/db";
import type { Storage } from "@platform/storage";
import { eq, sql } from "drizzle-orm";
import { jobRuns, type JobRunRow } from "./db/schema";
import { applyRetention } from "./inbox";
import { forgetLimits } from "./limits";
import { removeUnusedLogos } from "./logos";
import { fillSummaries } from "./summary";
import { removeAbandoned } from "./responses";
import { createUploadService, recountStorage } from "./uploads";

const JOB = "cleanup";

export interface CleanupCounts {
  /** Expired "save and finish later" links. */
  links: number;
  /** Unfinished responses with no link left. */
  unfinished: number;
  /** Submitted responses past their form's limit. */
  expired: number;
  uploads: number;
  /** Logos no form uses. */
  logos: number;
}

/** The counts in words, for a log. */
export const cleanupText = (c: CleanupCounts): string => `removed ${c.links} expired links, ${c.unfinished} unfinished responses, ${c.expired} responses past their form's limit, ${c.uploads} unattached uploads and ${c.logos} unused logos`;

/**
 * Runs it, unless it's running already, which gives null. One step going wrong doesn't stop
 * the rest; what went wrong is thrown at the end. Needs two connections: one only holds the lock.
 */
export async function runCleanup({ db, storage, billing, now = () => new Date() }: { db: Database; storage: Storage; billing: Billing; now?: () => Date }): Promise<CleanupCounts | null> {
  return db.transaction(async (lock) => {
    // The lock goes with the connection, so a server that stops halfway doesn't keep it.
    const got = await lock.execute<{ ok: boolean }>(sql`SELECT pg_try_advisory_xact_lock(hashtext('docket_cleanup')) AS ok`);
    if (!got.rows[0]!.ok) return null;
    const startedAt = now();
    await db.insert(jobRuns).values({ name: JOB, startedAt }).onConflictDoUpdate({ target: jobRuns.name, set: { startedAt } });

    const counts: CleanupCounts = { links: 0, unfinished: 0, expired: 0, uploads: 0, logos: 0 };
    const wrong: unknown[] = [];
    const step = (run: () => Promise<void>) => run().catch((e: unknown) => void wrong.push(e));
    await step(async () => {
      const r = await removeAbandoned(db, now());
      counts.links = r.tokens;
      counts.unfinished = r.responses;
    });
    await step(async () => void (counts.expired = await applyRetention(db, now())));
    await step(async () => void (await forgetLimits(db, now())));
    await step(async () => void (await fillSummaries(db)));
    await step(async () => void (counts.logos = await removeUnusedLogos(db, storage, now())));
    // Last, so that the uploads of what has just gone go too.
    await step(async () => void (counts.uploads = await createUploadService({ db, storage, billing }).removeUnattached(undefined, now())));
    await step(() => recountStorage(db, billing));

    const error = wrong.length ? wrong.map((e) => (e instanceof Error ? e.message : String(e))).join("\n").slice(0, 2000) : null;
    await db.update(jobRuns).set({ error, result: { ...counts }, ...(error ? {} : { finishedAt: now() }) }).where(eq(jobRuns.name, JOB));
    if (wrong.length) throw new AggregateError(wrong, error!);
    return counts;
  });
}

/** When it last ran, for whoever looks after the server. Null if it never has. */
export async function lastCleanup(db: Database): Promise<JobRunRow | null> {
  return (await db.select().from(jobRuns).where(eq(jobRuns.name, JOB)))[0] ?? null;
}
