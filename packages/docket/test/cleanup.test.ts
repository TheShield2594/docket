import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { newId } from "@platform/core";
import type { Storage } from "@platform/storage";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { applyRetention, cleanupText, createFormService, createResponseService, findPublishedForm, lastCleanup, runCleanup, tables, type PublishedForm } from "../src/server";
import { formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

describe.skipIf(!h)("clean-up", () => {
  afterAll(() => h.drop());
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const editor = auth.sessionFromCookie(auth.signIn("usr_dev_james"))!;
  const formsSvc = createFormService({ db: h.db, auth });
  const responses = createResponseService({ db: h.db, billing: createMemoryBilling() });
  const DAY = 86_400_000;
  const now = () => new Date("2026-12-20T10:00:00Z");

  let deleted: string[] = [];
  let broken = "";
  const storage = {
    deleteObject: async (key: string) => {
      if (key === broken) throw new Error("Storage is away.");
      deleted.push(key);
    },
  } as Partial<Storage> as Storage;
  beforeEach(async () => {
    [deleted, broken] = [[], ""];
    await h.db.delete(tables.files);
  });

  let n = 0;
  async function publish(days: number | null): Promise<PublishedForm> {
    const slug = `clean-${++n}`;
    const f = await formsSvc.create(editor, { title: "T", slug });
    await formsSvc.saveDraft(editor, f.id, formInput([{ id: "name", type: "text", label: "Name" }], { settings: { retention: { deleteAfterDays: days } } }), f.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, f.id, await formsSvc.previewPublish(editor, f.id));
    return (await findPublishedForm(h.db, slug))!;
  }
  async function submitted(form: PublishedForm, daysAgo: number): Promise<string> {
    const out = await responses.submit(form, { answers: { name: "Ada" }, today: "2026-12-20" });
    if (!out.ok) throw new Error(out.reason);
    await h.db.update(tables.responses).set({ submittedAt: new Date(now().getTime() - daysAgo * DAY) }).where(eq(tables.responses.id, out.id));
    return out.id;
  }
  async function file(form: PublishedForm, responseId: string | null, createdAt = new Date(0)) {
    const id = newId("fil");
    await h.db.insert(tables.files).values({ id, workspaceId: form.workspaceId, formId: form.id, responseId, fieldId: "f", storageKey: id, name: "a", size: 1, mimeType: "a/b", sha256: "0", createdAt });
    return id;
  }

  it("deletes in batches, with the files, and keeps a count by day", async () => {
    const form = await publish(30);
    const old = [];
    for (let i = 0; i < 5; i++) old.push(await submitted(form, 31));
    await submitted(form, 29);
    expect(await applyRetention(h.db, now(), 2)).toBe(5);
    expect(await formsSvc.expired(editor, form.id)).toEqual([{ day: "2026-12-20", count: 5 }]);

    const attached = await file(form, await submitted(form, 40), now());
    const gone = await runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now });
    expect(gone).toMatchObject({ expired: 1, uploads: 1 });
    expect(cleanupText(gone!)).toContain("1 responses past their form's limit");
    expect(deleted).toEqual([attached]);
    expect(await formsSvc.expired(editor, form.id)).toEqual([{ day: "2026-12-20", count: 6 }]);
    // Again finds nothing.
    expect(await runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now })).toEqual({ links: 0, unfinished: 0, expired: 0, uploads: 0, logos: 0 });
    expect(await lastCleanup(h.db)).toMatchObject({ finishedAt: now(), error: null, result: { expired: 0 } });
  });

  it("deletes unfinished responses once their link has run out", async () => {
    const form = await publish(null);
    const saved = await responses.saveProgress(form, { answers: { name: "Half" }, today: "2026-12-20" });
    if (!saved.ok) throw new Error(saved.reason);
    await h.db.update(tables.resumeTokens).set({ expiresAt: new Date(0) });
    expect(await runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now })).toMatchObject({ links: 1, unfinished: 1 });
  });

  it("never runs twice at once", async () => {
    await h.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('docket_cleanup'))`);
      expect(await runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now })).toBeNull();
    });
    expect(await runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now })).not.toBeNull();
  });

  it("goes on past a file that can't be deleted, says so, and tries it again", async () => {
    const form = await publish(null);
    broken = await file(form, null);
    const others = [];
    for (let i = 0; i < 120; i++) others.push(await file(form, null));
    await expect(runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now })).rejects.toThrow("Storage is away.");
    expect(deleted.sort()).toEqual(others.sort());
    expect((await h.db.select().from(tables.files)).map((f) => f.id)).toEqual([broken]);
    expect((await lastCleanup(h.db))!.error).toBe("Storage is away.");
    broken = "";
    expect(await runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now })).toMatchObject({ uploads: 1 });
    expect((await lastCleanup(h.db))!.error).toBeNull();
  });
});
