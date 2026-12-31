import { randomBytes } from "node:crypto";
import { connect, runMigrations } from "@platform/db";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createBilling, limitsFromEnv } from "../src";
import { billingMigrations } from "../src/migrations";

const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://docket:docket@localhost:5432/docket_test";
const name = `billing_t_${randomBytes(6).toString("hex")}`;
async function onServer(sql: string): Promise<boolean> {
  const c = new pg.Client({ connectionString: adminUrl });
  try {
    await c.connect();
  } catch (e) {
    // Skipped tests would look like passing ones there.
    if (process.env.CI) throw e;
    return false;
  }
  await c.query(sql);
  await c.end();
  return true;
}
const there = await onServer(`CREATE DATABASE ${name}`);

describe.skipIf(!there)("usage in the database", () => {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const h = connect({ url: url.toString(), max: 4 });
  afterAll(async () => {
    await h.close();
    await onServer(`DROP DATABASE ${name} WITH (FORCE)`);
  });

  it("adds up across processes, starts again each month, and keeps what's stored", async () => {
    await runMigrations(h.db, [billingMigrations]);
    let day = "2026-01-31";
    const options = { db: h.db, limits: { "docket.responses": 10, "docket.storage_bytes": 100 }, now: () => new Date(`${day}T12:00:00Z`) };
    const [web, worker] = [createBilling(options), createBilling(options)];
    expect(await web.getEntitlement("w", "docket")).toEqual({ active: true, limits: { responses: 10, storage_bytes: 100 } });
    await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? web : worker).recordUsage("w", "docket", "responses")));
    expect(await web.recordUsage("w", "docket", "responses")).toEqual({ used: 11, overLimit: true });
    expect(await web.recordUsage("other", "docket", "responses")).toEqual({ used: 1, overLimit: false });
    expect(await web.recordUsage("w", "docket", "storage_bytes", 5_000_000_000)).toEqual({ used: 5_000_000_000, overLimit: true });
    day = "2026-02-01";
    expect(await web.recordUsage("w", "docket", "responses")).toEqual({ used: 1, overLimit: false });
    expect(await worker.releaseUsage("w", "docket", "storage_bytes", 4_999_999_950)).toEqual({ used: 50, overLimit: false });
    expect(await worker.setUsage("w", "docket", "storage_bytes", 70)).toEqual({ used: 70, overLimit: false });
    expect(await worker.releaseUsage("w", "docket", "storage_bytes", 500)).toEqual({ used: 0, overLimit: false });
    await expect(web.setUsage("w", "docket", "storage_bytes", -1)).rejects.toThrow(/non-negative/);
  });
});

it("reads limits from the environment", () => {
  expect(limitsFromEnv({})).toEqual({});
  expect(limitsFromEnv({ PLAN_LIMITS: "docket.responses=1000, docket.storage_bytes=5000000000" })).toEqual({ "docket.responses": 1000, "docket.storage_bytes": 5_000_000_000 });
  expect(() => limitsFromEnv({ PLAN_LIMITS: "responses" })).toThrow(/should be like/);
});
