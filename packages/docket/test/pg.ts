/**
 * A throwaway PostgreSQL database per test file: created from TEST_DATABASE_URL's
 * server, migrated, and dropped afterwards. Test files can run in parallel and
 * nothing in TEST_DATABASE_URL itself is touched. If no server is reachable,
 * `testDb()` returns null and the caller skips.
 */
import { randomBytes } from "node:crypto";
import { connect, runMigrations, type DbHandle } from "@platform/db";
import pg from "pg";
import { docketMigrations } from "../src/server/migrations";

const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://docket:docket@localhost:5432/docket_test";

export interface TestDb extends DbHandle {
  /** Closes the pool and drops the database. */
  drop(): Promise<void>;
}

export async function testDb(): Promise<TestDb | null> {
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (e) {
    // Skipped tests would look like passing ones there.
    if (process.env.CI) throw e;
    console.warn(`Skipping database tests: no PostgreSQL at ${adminUrl.replace(/:[^:@/]+@/, ":***@")}.`);
    return null;
  }
  const name = `docket_t_${randomBytes(6).toString("hex")}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const handle = connect({ url: url.toString(), max: 4 });
  await runMigrations(handle.db, [docketMigrations]);

  return {
    ...handle,
    async drop() {
      await handle.close();
      const c = new pg.Client({ connectionString: adminUrl });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}
