/**
 * Runs Docket's migrations against a real PostgreSQL database and checks the
 * constraints that protect the data. Uses TEST_DATABASE_URL (default: the local
 * `docket_test` database) and wipes its public schema first. Skipped, with a
 * note, if no database is reachable.
 */
import { connect, runMigrations, type DbHandle } from "@platform/db";
import { newId } from "@platform/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fromResponseRecord, tables, toResponseRecord } from "../src/server";
import { docketMigrations } from "../src/server/migrations";
import type { ResponseRecord } from "../src/schema";
import { form } from "./helpers";

const url = process.env.TEST_DATABASE_URL ?? "postgres://docket:docket@localhost:5432/docket_test";

async function reachable(): Promise<boolean> {
  const probe = connect({ url, max: 1 });
  try {
    await probe.pool.query("select 1");
    return true;
  } catch {
    console.warn(`Skipping database tests: no PostgreSQL at ${url.replace(/:[^:@/]+@/, ":***@")}.`);
    return false;
  } finally {
    await probe.close();
  }
}
const hasDb = await reachable();

const definition = form([{ id: "name", type: "text", label: "Name", required: true }]);

function record(over: Partial<ResponseRecord> = {}): ResponseRecord {
  return {
    id: newId("rsp"),
    formId: "",
    formVersion: 1,
    workspaceId: "wsp_test",
    state: "submitted",
    status: "new",
    outcome: null,
    outcomeReason: null,
    closedAt: null,
    assigneeId: null,
    revision: 1,
    data: { name: "Ada" },
    participants: [{ id: newId("prt"), role: "respondent", userId: null, email: "ada@example.com", fieldScope: null }],
    meta: {
      startedAt: "2026-12-11T15:02:11.000Z",
      submittedAt: "2026-12-11T15:09:40.000Z",
      lastSavedAt: "2026-12-11T15:09:40.000Z",
      lastPageId: "p1",
      prefilledFields: [],
      overLimit: false,
    },
    ...over,
  };
}

/** Postgres error code of a rejected promise (drizzle wraps the driver error in `cause`). */
async function pgCode(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.code ?? err.cause?.code;
  }
  return undefined;
}

describe.skipIf(!hasDb)("database", () => {
  let h: DbHandle;
  let formId: string;

  beforeAll(async () => {
    h = connect({ url, max: 2 });
    await h.pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await runMigrations(h.db, [docketMigrations]);
    formId = newId("frm");
    await h.db.insert(tables.forms).values({ id: formId, workspaceId: "wsp_test", slug: "household-benefits", draft: definition, createdBy: "usr_a" });
    await h.db.insert(tables.formVersions).values({ formId, version: 1, definition, publishedBy: "usr_a" });
  });
  afterAll(() => h?.close());

  it("applies migrations once and is safe to run again", async () => {
    await runMigrations(h.db, [docketMigrations]);
    const { rows } = await h.pool.query("select count(*)::int as n from docket_migrations");
    expect(rows[0].n).toBe(2);
    const { rows: names } = await h.pool.query("select table_name from information_schema.tables where table_schema = 'public' order by 1");
    expect(names.map((r) => r.table_name)).toEqual([
      "docket_files",
      "docket_form_versions",
      "docket_forms",
      "docket_migrations",
      "docket_response_activity",
      "docket_response_notes",
      "docket_response_revisions",
      "docket_responses",
      "docket_resume_tokens",
    ]);
  });

  it("stores a response and reads back the same record", async () => {
    const r = record({ formId });
    await h.db.insert(tables.responses).values(fromResponseRecord(r));
    const [row] = await h.db.select().from(tables.responses).where(eq(tables.responses.id, r.id));
    expect(toResponseRecord(row!)).toEqual(r);
  });

  it("keeps slugs unique and well-formed", async () => {
    const dup = h.db.insert(tables.forms).values({ id: newId("frm"), workspaceId: "wsp_b", slug: "household-benefits", draft: definition, createdBy: "usr_b" });
    expect(await pgCode(dup)).toBe("23505");
    for (const slug of ["Has-Caps", "-edge", "ab", "a_b_c"]) {
      const bad = h.db.insert(tables.forms).values({ id: newId("frm"), workspaceId: "wsp_b", slug, draft: definition, createdBy: "usr_b" });
      expect(await pgCode(bad), slug).toBe("23514");
    }
  });

  it("only accepts responses against a published version", async () => {
    expect(await pgCode(h.db.insert(tables.responses).values(fromResponseRecord(record({ formId, formVersion: 2 }))))).toBe("23503");
  });

  it("enforces the submitted / partial lifecycle and the decision fields", async () => {
    const partialWithStatus = record({ formId, state: "partial", meta: { ...record().meta, submittedAt: null } });
    expect(await pgCode(h.db.insert(tables.responses).values(fromResponseRecord(partialWithStatus)))).toBe("23514");
    const submittedNoStatus = record({ formId, status: null });
    expect(await pgCode(h.db.insert(tables.responses).values(fromResponseRecord(submittedNoStatus)))).toBe("23514");
    const reasonOnly = record({ formId, outcomeReason: "Missing proof" });
    expect(await pgCode(h.db.insert(tables.responses).values(fromResponseRecord(reasonOnly)))).toBe("23514");
    const partial = record({ formId, state: "partial", status: null, meta: { ...record().meta, submittedAt: null } });
    await h.db.insert(tables.responses).values(fromResponseRecord(partial));
    const decided = record({ formId, outcome: "rejected", outcomeReason: "Income over the limit", closedAt: "2026-12-12T10:00:00.000Z" });
    await h.db.insert(tables.responses).values(fromResponseRecord(decided));
  });

  it("never lets a published version or the activity log change", async () => {
    const change = h.db.update(tables.formVersions).set({ publishedBy: "usr_x" }).where(eq(tables.formVersions.formId, formId));
    expect(await pgCode(change)).toBe("23514");

    const r = record({ formId });
    await h.db.insert(tables.responses).values(fromResponseRecord(r));
    const activityId = newId("act");
    await h.db.insert(tables.responseActivity).values({ id: activityId, responseId: r.id, actorType: "respondent", type: "submitted" });
    expect(await pgCode(h.db.update(tables.responseActivity).set({ type: "edited" }).where(eq(tables.responseActivity.id, activityId)))).toBe("23514");
  });

  it("won't delete a form that still has responses, and cascades a response's records", async () => {
    expect(await pgCode(h.db.delete(tables.forms).where(eq(tables.forms.id, formId)))).toBe("23503");

    const r = record({ formId });
    await h.db.insert(tables.responses).values(fromResponseRecord(r));
    await h.db.insert(tables.responseNotes).values({ id: newId("not"), responseId: r.id, authorId: "usr_a", body: "Called back." });
    await h.db.insert(tables.responseActivity).values({ id: newId("act"), responseId: r.id, actorType: "system", type: "submitted" });
    await h.db.insert(tables.resumeTokens).values({ tokenHash: "a".repeat(64), responseId: r.id, expiresAt: new Date("2027-01-01") });
    await h.db.insert(tables.files).values({
      id: newId("fil"),
      workspaceId: "wsp_test",
      formId,
      responseId: r.id,
      fieldId: "proof",
      storageKey: `docket/wsp_test/${newId("fil").toLowerCase()}`,
      name: "pay.pdf",
      size: 1000,
      mimeType: "application/pdf",
      sha256: "b".repeat(64),
    });
    await h.db.delete(tables.responses).where(eq(tables.responses.id, r.id));
    const { rows } = await h.pool.query(
      `select (select count(*) from docket_response_notes where response_id = $1)
            + (select count(*) from docket_response_activity where response_id = $1)
            + (select count(*) from docket_resume_tokens where response_id = $1)
            + (select count(*) from docket_files where response_id = $1) as n`,
      [r.id],
    );
    expect(Number(rows[0].n)).toBe(0);
  });

  it("finds the inbox with the inbox index", async () => {
    const client = await h.pool.connect();
    try {
      await client.query("SET enable_seqscan = off");
      const plan = await client.query("EXPLAIN SELECT id FROM docket_responses WHERE form_id = $1 AND state = 'submitted' ORDER BY submitted_at DESC LIMIT 50", [formId]);
      expect(JSON.stringify(plan.rows)).toContain("docket_responses_inbox_idx");
    } finally {
      await client.query("RESET enable_seqscan");
      client.release();
    }
  });
});

describe("migration settings", () => {
  it("point at the committed folder", () => {
    expect(docketMigrations.moduleId).toBe("docket");
    expect(docketMigrations.folder).toMatch(/packages\/docket\/drizzle$/);
  });

  it("maps a record to a row and back without loss", () => {
    const r = record({ formId: "frm_x", closedAt: "2026-12-12T10:00:00.000Z", outcome: "approved" });
    const row = { ...fromResponseRecord(r), updatedAt: new Date() } as Parameters<typeof toResponseRecord>[0];
    expect(toResponseRecord(row)).toEqual(r);
  });
});
