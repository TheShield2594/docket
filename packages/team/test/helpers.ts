import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDevAuth, devMembers, type Member } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { connect, runMigrations } from "@platform/db";
import { createLocalStorage } from "@platform/storage";
import type { Model, ModelConfig } from "@platform/llm/model";
import pg from "pg";
import { createSecretBox, createTeam, type CallServer, type EntityProvider, type MailTransport, type NoticeDeps, type OAuthOptions } from "../src/server";
import { teamMigrations } from "../src/server/migrations";

const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://docket:docket@localhost:5432/docket_test";

/** A throwaway database with the team apps on it, or null without a PostgreSQL server. */
export async function setup(transport: MailTransport = noTransport, oauth?: OAuthOptions, calendars?: OAuthOptions, calls?: CallServer, model?: (config: ModelConfig) => Model, entities?: EntityProvider[], fetcher?: typeof fetch, notices?: NoticeDeps) {
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (e) {
    // Skipped tests would look like passing ones there.
    if (process.env.CI) throw e;
    console.warn("Skipping database tests: no PostgreSQL server.");
    return null;
  }
  const name = `team_t_${randomBytes(6).toString("hex")}`;
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const h = connect({ url: url.toString(), max: 8 });
  await runMigrations(h.db, [teamMigrations]);

  const outsider: Member = { user: { id: "usr_other", name: "Other", email: "o@example.test" }, workspaceId: "wsp_other", role: "admin" };
  const auth = createDevAuth({ secret: "s".repeat(32), members: [...devMembers, outsider], env: "test" });
  const as = (id: string) => auth.sessionFromCookie(auth.signIn(id))!;
  const root = await mkdtemp(join(tmpdir(), "team-"));
  const storage = createLocalStorage({ root, secret: "x".repeat(32), urlBase: "/f" });
  const billing = createMemoryBilling();
  const team = createTeam({ db: h.db, auth, billing, mail: { storage, secrets: createSecretBox("m".repeat(32)), transport, oauth, anyPort: true }, calendars, calls, model, fetch: fetcher, notices, ...(entities ? { entities } : {}) });
  return {
    ...h,
    team,
    auth,
    billing,
    storage,
    /** Admin, editor, viewer, and an admin of a different workspace. */
    maria: as("usr_dev_maria"),
    james: as("usr_dev_james"),
    lena: as("usr_dev_lena"),
    other: as("usr_other"),
    async drop() {
      await h.close();
      await rm(root, { recursive: true, force: true });
      const c = new pg.Client({ connectionString: adminUrl });
      await c.connect();
      // The pool says it's closed a little before its connections are. Dropping the database under one is an error nothing catches.
      for (let i = 0; i < 100; i++) {
        if (!(await c.query("SELECT 1 FROM pg_stat_activity WHERE datname = $1", [name])).rowCount) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}
export type Setup = NonNullable<Awaited<ReturnType<typeof setup>>>;

const noTransport: MailTransport = {
  look: async () => {},
  change: async (_c, _a, changes) => changes.map(() => null),
  verify: async () => {},
  receive: async () => {},
  send: async () => {},
};
