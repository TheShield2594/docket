import { AccessDenied, createDevAuth, devMembers, type Member } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { newId } from "@platform/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { FormDefinitionInput } from "../src/schema";
import { applyRetention, createFormService, createInboxService, createResponseService, findPublishedForm, fillSummaries, InboxError, summarise, tables, type PublishedForm } from "../src/server";
import { form as buildForm, formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

describe("summarise", () => {
  it("joins the first two top-level text answers and skips the rest", () => {
    const def = buildForm([
      { id: "email", type: "email", label: "Email" },
      { id: "first", type: "text", label: "First" },
      { id: "blank", type: "text", label: "Blank" },
      { id: "last", type: "text", label: "Last" },
      { id: "more", type: "text", label: "More" },
    ]);
    expect(summarise(def, { email: "a@b.c", first: " Ada ", blank: "  ", last: "Lovelace", more: "x" })).toBe("Ada Lovelace");
    expect(summarise(undefined, { first: "Ada" })).toBe("");
  });
});

describe.skipIf(!h)("inbox service", () => {
  afterAll(() => h.drop());

  const outsider: Member = { user: { id: "usr_other", name: "Other", email: "o@example.test" }, workspaceId: "wsp_other", role: "admin" };
  const auth = createDevAuth({ secret: "s".repeat(32), members: [...devMembers, outsider], env: "test" });
  const as = (id: string) => auth.sessionFromCookie(auth.signIn(id))!;
  const admin = as("usr_dev_maria");
  const editor = as("usr_dev_james");
  const viewer = as("usr_dev_lena");
  const other = as("usr_other");

  const formsSvc = createFormService({ db: h.db, auth });
  const responses = createResponseService({ db: h.db, billing: createMemoryBilling() });
  const inbox = createInboxService({ db: h.db, auth });
  const today = "2026-12-12";

  const fields = [
    { id: "name", type: "text", label: "Name", required: true },
    { id: "town", type: "text", label: "Town" },
    { id: "proof", type: "file", label: "Proof" },
  ] as Parameters<typeof formInput>[0];

  let n = 0;
  async function publish(extra: Partial<FormDefinitionInput> = {}): Promise<PublishedForm> {
    const slug = `inbox-${++n}`;
    const f = await formsSvc.create(editor, { title: `Form ${n}`, slug });
    await formsSvc.saveDraft(editor, f.id, formInput(fields, { title: `Form ${n}`, ...extra }), f.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, f.id, await formsSvc.previewPublish(editor, f.id));
    return (await findPublishedForm(h.db, slug))!;
  }
  async function submit(form: PublishedForm, name: string, town = "Leeds") {
    const out = await responses.submit(form, { answers: { name, town }, today });
    if (!out.ok) throw new Error(out.reason);
    return out;
  }
  const activity = async (id: string) =>
    (await h.db.select().from(tables.responseActivity).where(eq(tables.responseActivity.responseId, id))).sort((a, b) => +a.at - +b.at);
  const expectError = async (p: Promise<unknown>, code: string, message?: RegExp) => {
    const e = await p.then(
      () => null,
      (err: unknown) => err,
    );
    expect(e).toBeInstanceOf(InboxError);
    expect((e as InboxError).code).toBe(code);
    if (message) expect((e as InboxError).message).toMatch(message);
  };

  describe("list", () => {
    it("shows submitted responses newest first, with counts per group, and never partials", async () => {
      const form = await publish();
      const a = await submit(form, "Ada");
      const b = await submit(form, "Bo");
      await responses.saveProgress(form, { answers: { name: "Half" }, today });

      const page = await inbox.list(viewer, { formId: form.id });
      expect(page.rows.map((r) => r.id)).toEqual([b.id, a.id]);
      expect(page.rows[0]).toMatchObject({ reference: b.reference, formTitle: form.definition.title, status: "new", firstStage: "new", outcome: null, closed: false, assigneeName: null, summary: "Bo Leeds", overLimit: false });
      expect(page.total).toBe(2);
      expect(page.stages).toEqual(["new", "in_review"]);
      expect(page.counts).toMatchObject({ open: 2, new: 2, in_review: 0, decided: 0, closed: 0, all: 2 });
      expect(page.pageSize).toBe(50);
      expect(page.page).toBe(1);
    });

    it("filters by group: stage, decided, closed, all", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      const b = await submit(form, "B");
      const c = await submit(form, "C");
      const d = await submit(form, "D");
      await inbox.setStatus(editor, b.id, "in_review");
      await inbox.decide(editor, c.id, "approved", null);
      await inbox.close(editor, d.id);

      const ids = async (group: string) => (await inbox.list(viewer, { formId: form.id, group })).rows.map((r) => r.id).sort();
      expect(await ids("new")).toEqual([a.id]);
      expect(await ids("in_review")).toEqual([b.id]);
      expect(await ids("decided")).toEqual([c.id]);
      const undecided = await inbox.list(viewer, { formId: form.id, undecided: true });
      expect(undecided.total).toBe(2);
      expect(undecided.rows.some((r) => r.id === c.id)).toBe(false);
      expect(await ids("closed")).toEqual([d.id]);
      expect(await ids("open")).toEqual([a.id, b.id, c.id].sort());
      expect(await ids("all")).toEqual([a.id, b.id, c.id, d.id].sort());
      expect((await inbox.list(viewer, { formId: form.id })).counts).toMatchObject({ open: 3, new: 1, in_review: 1, decided: 1, closed: 1, all: 4 });
    });

    it("filters by assignee: me, none, or a person", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      const b = await submit(form, "B");
      await submit(form, "C");
      await inbox.assign(editor, a.id, "usr_dev_james");
      await inbox.assign(editor, b.id, "usr_dev_maria");
      const list = async (assignee: string, who = editor) => (await inbox.list(who, { formId: form.id, assignee })).rows;
      expect((await list("me")).map((r) => r.id)).toEqual([a.id]);
      expect((await list("me"))[0]!.assigneeName).toBe("James Reyes");
      expect((await list("usr_dev_maria")).map((r) => r.id)).toEqual([b.id]);
      expect(await list("none")).toHaveLength(1);
    });

    it("finds a response by its reference, with or without the dash, or by words in the answers", async () => {
      const form = await publish();
      const a = await submit(form, "Ada", "Halifax");
      await submit(form, "Bo", "York");
      const find = async (q: string) => (await inbox.list(viewer, { formId: form.id, q })).rows.map((r) => r.id);
      expect(await find(a.reference)).toEqual([a.id]);
      expect(await find(a.reference.replace("-", "").toLowerCase())).toEqual([a.id]);
      expect(await find("halif")).toEqual([a.id]);
      expect(await find("100%_\\")).toEqual([]);
      expect(await find("   ")).toHaveLength(2);
    });

    it("lists every form in the workspace, and only that workspace", async () => {
      const f1 = await publish();
      const f2 = await publish({ settings: { docket: { statuses: ["triage", "new"] } } } as Partial<FormDefinitionInput>);
      await submit(f1, "One");
      await submit(f2, "Two");
      const page = await inbox.list(viewer);
      expect(page.total).toBeGreaterThanOrEqual(2);
      expect(page.stages).toEqual(expect.arrayContaining(["new", "in_review", "triage"]));
      expect(new Set(page.stages).size).toBe(page.stages.length);
      expect((await inbox.list(other)).total).toBe(0);
    });

    it("pages through 50 at a time", async () => {
      const form = await publish();
      for (let i = 0; i < 52; i++) await submit(form, `P${i}`);
      const p1 = await inbox.list(viewer, { formId: form.id });
      const p2 = await inbox.list(viewer, { formId: form.id, page: 2 });
      expect(p1.rows).toHaveLength(50);
      expect(p2.rows).toHaveLength(2);
      expect(p2.total).toBe(52);
      expect((await inbox.list(viewer, { formId: form.id, page: Number.NaN })).page).toBe(1);
      expect((await inbox.list(viewer, { formId: form.id, page: -3 })).page).toBe(1);
    });

    it("counts responses saved over the plan limit, and keeps stages that were removed from the form", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      await h.db.update(tables.responses).set({ overLimit: true, status: "legacy" }).where(eq(tables.responses.id, a.id));
      const page = await inbox.list(viewer, { formId: form.id });
      expect(page.overLimit).toBe(1);
      expect(page.rows[0]!.overLimit).toBe(true);
      expect(page.stages).toEqual(["new", "in_review", "legacy"]);
      expect(page.counts.legacy).toBe(1);
      expect((await inbox.list(viewer, { formId: "frm_missing" })).stages).toEqual([]);
    });

    it("needs someone signed in to the workspace", async () => {
      await expect(inbox.list(null)).rejects.toBeInstanceOf(AccessDenied);
    });
  });

  describe("get", () => {
    it("returns the response with the version it was filled against, activity, notes, files and members", async () => {
      const form = await publish();
      const fileId = newId("fil");
      await h.db.insert(tables.files).values({ id: fileId, workspaceId: form.workspaceId, formId: form.id, fieldId: "proof", storageKey: `k/${fileId}`, name: "p.pdf", size: 3, mimeType: "application/pdf", sha256: "0".repeat(64) });
      const out = await responses.submit(form, { answers: { name: "Ada", proof: [{ fileId, name: "p.pdf", size: 3, mimeType: "application/pdf" }] }, today });
      if (!out.ok) throw new Error(out.reason);
      await inbox.addNote(editor, out.id, "Called them.");

      const d = await inbox.get(viewer, out.id);
      expect(d.reference).toBe(out.reference);
      expect(d.form).toMatchObject({ id: form.id, slug: (await formsSvc.get(editor, form.id)).slug, title: form.definition.title });
      expect(d.form.definition).toEqual(form.definition);
      expect(d.form.workflow.statuses).toEqual(["new", "in_review"]);
      expect(d.activity.map((a) => [a.type, a.actorName])).toEqual([
        ["submitted", null],
        ["note_added", "James Reyes"],
      ]);
      expect(d.notes.map((x) => [x.body, x.authorName])).toEqual([["Called them.", "James Reyes"]]);
      expect(d.files.map((f) => f.id)).toEqual([fileId]);
      expect(d.members).toHaveLength(3);
      expect((await inbox.file(viewer, fileId)).name).toBe("p.pdf");
    });

    it("hides other workspaces' responses and files, and partial responses", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      await expectError(inbox.get(other, a.id), "not_found");
      await expectError(inbox.get(viewer, "rsp_nope"), "not_found");
      const saved = await responses.saveProgress(form, { answers: { name: "Half" }, today });
      if (!saved.ok) throw new Error();
      const partial = (await responses.resume(form, saved.token))!;
      await expectError(inbox.get(viewer, partial.responseId), "not_found");
      await expectError(inbox.file(viewer, "fil_nope"), "not_found");
    });
  });

  describe("changes", () => {
    it("moves between stages and logs from/to", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      const row = await inbox.setStatus(editor, a.id, "in_review");
      expect(row.status).toBe("in_review");
      const log = await activity(a.id);
      expect(log.at(-1)).toMatchObject({ type: "status_changed", actorType: "user", actorId: "usr_dev_james", detail: { from: "new", to: "in_review" } });
      await expectError(inbox.setStatus(editor, a.id, "in_review"), "conflict");
      await expectError(inbox.setStatus(editor, a.id, "nowhere"), "invalid");
    });

    it("records a decision, requiring a reason where the form says so, and undoes it keeping the history", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      await expectError(inbox.decide(editor, a.id, "rejected", "  "), "invalid", /reason is required/);
      await expectError(inbox.decide(editor, a.id, "maybe", null), "invalid");
      await expectError(inbox.decide(editor, a.id, "rejected", "x".repeat(2001)), "invalid");
      const row = await inbox.decide(editor, a.id, "rejected", "  Not eligible. ");
      expect(row).toMatchObject({ outcome: "rejected", outcomeReason: "Not eligible." });
      await expectError(inbox.decide(editor, a.id, "approved", null), "conflict", /Undo it first/);

      expect((await inbox.list(viewer, { formId: form.id, group: "decided" })).rows).toHaveLength(1);
      const undone = await inbox.undoDecision(editor, a.id);
      expect(undone).toMatchObject({ outcome: null, outcomeReason: null, status: "new" });
      await expectError(inbox.undoDecision(editor, a.id), "conflict");
      expect((await activity(a.id)).slice(-2).map((x) => [x.type, x.detail])).toEqual([
        ["outcome_recorded", { outcome: "rejected", reason: "Not eligible." }],
        ["outcome_undone", { outcome: "rejected", reason: "Not eligible." }],
      ]);
    });

    it("assigns to workspace members only, and unassigns", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      await expectError(inbox.assign(editor, a.id, "usr_other"), "invalid");
      expect((await inbox.assign(editor, a.id, "usr_dev_lena")).assigneeId).toBe("usr_dev_lena");
      await expectError(inbox.assign(editor, a.id, "usr_dev_lena"), "conflict", /already/);
      expect((await inbox.assign(editor, a.id, null)).assigneeId).toBeNull();
      await expectError(inbox.assign(editor, a.id, null), "conflict", /isn't assigned/);
      expect((await activity(a.id)).slice(-2).map((x) => x.detail)).toEqual([
        { from: null, to: "usr_dev_lena" },
        { from: "usr_dev_lena", to: null },
      ]);
    });

    it("closes and reopens, keeping the stage and decision, and blocks changes while closed", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      await inbox.decide(editor, a.id, "approved", null);
      const closed = await inbox.close(editor, a.id);
      expect(closed.closedAt).toBeInstanceOf(Date);
      await expectError(inbox.close(editor, a.id), "conflict");
      await expectError(inbox.setStatus(editor, a.id, "in_review"), "conflict", /Reopen/);
      await expectError(inbox.decide(editor, a.id, "approved", null), "conflict", /Reopen/);
      await expectError(inbox.undoDecision(editor, a.id), "conflict", /Reopen/);
      const open = await inbox.reopen(editor, a.id);
      expect(open).toMatchObject({ closedAt: null, outcome: "approved", status: "new" });
      await expectError(inbox.reopen(editor, a.id), "conflict");
    });

    it("applies bulk close, reopen and assign in one pass", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      const b = await submit(form, "B");
      const c = await submit(form, "C");
      await inbox.close(editor, a.id);
      expect(await inbox.closeMany(editor, [a.id, b.id, "missing"])).toMatchObject({ changed: [b.id], failed: [{ id: a.id, reference: a.reference, message: "It's already closed." }, { id: "missing" }] });
      expect((await inbox.get(viewer, b.id)).response.closedAt).toBeInstanceOf(Date);
      expect((await inbox.reopenMany(editor, [a.id, b.id, c.id])).changed.sort()).toEqual([a.id, b.id].sort());
      expect(await inbox.reopenMany(editor, [a.id])).toMatchObject({ changed: [], failed: [{ id: a.id }] });
      expect(await inbox.assignMany(editor, [a.id, b.id, a.id], "usr_dev_lena")).toEqual({ changed: [a.id, b.id], failed: [] });
      expect(await inbox.assignMany(editor, [a.id], "usr_dev_lena")).toMatchObject({ changed: [], failed: [{ id: a.id }] });
      await expectError(inbox.assignMany(editor, [a.id], "usr_other"), "invalid");
      const [x, y] = [await submit(form, "X"), await submit(form, "Y")];
      await inbox.close(editor, x.id);
      expect(await inbox.moveMany(editor, [x.id, y.id], "in_review")).toMatchObject({ changed: [y.id], failed: [{ id: x.id, message: "Reopen the response before changing its stage." }] });
      await expect(inbox.closeMany(viewer, [c.id])).rejects.toBeInstanceOf(AccessDenied);
      expect((await activity(b.id)).map((x) => x.type).sort()).toEqual(["assigned", "closed", "reopened", "submitted"]);
    });

    it("gives each of many responses its own entry, whatever happens to the others", async () => {
      const form = await publish();
      const all = [];
      for (let i = 0; i < 20; i++) all.push(await submit(form, `P${i}`));
      expect((await inbox.assignMany(editor, all.map((r) => r.id), "usr_dev_lena")).changed).toHaveLength(20);
      const entries = await h.db.select({ at: tables.responseActivity.at, id: tables.responseActivity.responseId, tx: sql<string>`xmin::text` }).from(tables.responseActivity).where(and(inArray(tables.responseActivity.responseId, all.map((r) => r.id)), eq(tables.responseActivity.type, "assigned")));
      expect(new Set(entries.map((e) => e.id)).size).toBe(20);
      // Each in a transaction of its own.
      expect(new Set(entries.map((e) => e.tx)).size).toBe(20);
    });

    it("sorts by who and by how long they've waited, across pages and filters, and finds late ones", async () => {
      const form = await publish({ settings: { docket: { targetDays: { new: 2 } } } });
      const [c, a, b, none] = [await submit(form, "cleo"), await submit(form, "Abe"), await submit(form, "Bea"), await submit(form, "Zed")];
      await h.db.update(tables.responses).set({ summary: "" }).where(eq(tables.responses.id, none.id));
      const ago = (id: string, days: number) => h.db.update(tables.responses).set({ stageChangedAt: new Date(Date.now() - days * 86_400_000 - 60_000) }).where(eq(tables.responses.id, id));
      await ago(a.id, 2);
      await ago(b.id, 5);
      await ago(c.id, 3);
      const list = async (q: object) => (await inbox.list(viewer, { formId: form.id, ...q })).rows.map((r) => r.id);
      expect(await list({})).toEqual([none.id, b.id, a.id, c.id]);
      expect(await list({ dir: "asc" })).toEqual([c.id, a.id, b.id, none.id]);
      expect(await list({ sort: "respondent" })).toEqual([a.id, b.id, c.id, none.id]);
      expect(await list({ sort: "respondent", dir: "desc" })).toEqual([c.id, b.id, a.id, none.id]);
      expect(await list({ sort: "waiting" })).toEqual([b.id, c.id, a.id, none.id]);
      const late = await inbox.list(viewer, { formId: form.id, late: true, sort: "waiting" });
      expect(late).toMatchObject({ late: 2, hasTargets: true, total: 2 });
      expect(late.rows.map((r) => [r.id, r.targetDays])).toEqual([[b.id, 2], [c.id, 2]]);
      // Moving it on starts the wait again, and a decision ends it.
      await inbox.setStatus(editor, b.id, "in_review");
      await inbox.decide(editor, c.id, "approved", null);
      const now = await inbox.list(viewer, { formId: form.id, sort: "waiting" });
      expect(now.late).toBe(0);
      expect(now.rows.map((r) => r.id)).toEqual([a.id, none.id, b.id, c.id]);
      expect(now.rows.at(-1)!.waitingSince).toBeNull();
      await inbox.assign(editor, a.id, "usr_dev_lena");
      expect((await inbox.list(viewer, { formId: form.id, assignee: "me" })).unassigned).toBe(3);
    });

    it("stores what a response is called, and fills it in for older ones", async () => {
      const form = await publish();
      const a = await submit(form, "Ada");
      await h.db.update(tables.responses).set({ summary: null }).where(eq(tables.responses.id, a.id));
      expect((await inbox.list(viewer, { formId: form.id })).rows[0]!.summary).toBe("Ada Leeds");
      expect(await fillSummaries(h.db, 1)).toBeGreaterThan(0);
      expect((await inbox.get(viewer, a.id)).response.summary).toBe("Ada Leeds");
      await inbox.redact(admin, a.id, { fields: "all" });
      expect((await inbox.get(viewer, a.id)).response.summary).toBe("");
    });

    it("lets viewers read but not change anything, and refuses other workspaces", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      await expect(inbox.setStatus(viewer, a.id, "in_review")).rejects.toBeInstanceOf(AccessDenied);
      await expect(inbox.addNote(viewer, a.id, "hi")).rejects.toBeInstanceOf(AccessDenied);
      await expectError(inbox.setStatus(other, a.id, "in_review"), "not_found");
      await expectError(inbox.addNote(other, a.id, "hi"), "not_found");
    });

    it("never lets two people record a decision at once", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      const results = await Promise.allSettled([inbox.decide(editor, a.id, "approved", null), inbox.decide(admin, a.id, "approved", null)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((await activity(a.id)).filter((x) => x.type === "outcome_recorded")).toHaveLength(1);
    });
  });

  describe("notes", () => {
    it("adds and edits notes; only the author can edit", async () => {
      const form = await publish();
      const a = await submit(form, "A");
      await expectError(inbox.addNote(editor, a.id, "   "), "invalid");
      await expectError(inbox.addNote(editor, a.id, "x".repeat(10_001)), "invalid");
      const note = await inbox.addNote(editor, a.id, "  First call.  ");
      expect(note.body).toBe("First call.");
      const edited = await inbox.editNote(editor, note.id, "First call, no answer.");
      expect(edited.body).toBe("First call, no answer.");
      expect(edited.editedAt).toBeInstanceOf(Date);
      await expectError(inbox.editNote(admin, note.id, "Mine now"), "invalid", /Only the person/);
      await expectError(inbox.editNote(other, note.id, "x"), "not_found");
      await expectError(inbox.editNote(editor, note.id, ""), "invalid");
    });
  });

  describe("deleting", () => {
    it("is for admins; it removes the response and its history, and leaves uploads for the clean-up", async () => {
      const form = await publish();
      const fileId = newId("fil");
      await h.db.insert(tables.files).values({ id: fileId, workspaceId: form.workspaceId, formId: form.id, fieldId: "proof", storageKey: `k/${fileId}`, name: "p.pdf", size: 3, mimeType: "application/pdf", sha256: "0".repeat(64) });
      const out = await responses.submit(form, { answers: { name: "Ada", proof: [{ fileId, name: "p.pdf", size: 3, mimeType: "application/pdf" }] }, today });
      if (!out.ok) throw new Error();
      await inbox.addNote(editor, out.id, "x");
      await expect(inbox.remove(editor, out.id)).rejects.toBeInstanceOf(AccessDenied);
      await inbox.remove(admin, out.id);
      await expectError(inbox.get(admin, out.id), "not_found");
      expect(await activity(out.id)).toEqual([]);
      const [file] = await h.db.select().from(tables.files).where(eq(tables.files.id, fileId));
      expect(file).toMatchObject({ responseId: null, createdAt: new Date(0) });
      await expectError(inbox.remove(admin, out.id), "not_found");
    });
  });

  describe("retention", () => {
    it("deletes submitted responses older than the form's limit and leaves the rest", async () => {
      const kept = await publish();
      const short = await publish({ settings: { retention: { deleteAfterDays: 30 } } } as Partial<FormDefinitionInput>);
      const oldOne = await submit(short, "Old");
      const newOne = await submit(short, "New");
      const keptOne = await submit(kept, "Kept");
      const fileId = newId("fil");
      await h.db.insert(tables.files).values({ id: fileId, workspaceId: short.workspaceId, formId: short.id, fieldId: "proof", responseId: oldOne.id, storageKey: `k/${fileId}`, name: "p.pdf", size: 3, mimeType: "application/pdf", sha256: "0".repeat(64) });
      const longAgo = new Date(Date.now() - 31 * 86_400_000);
      await h.db.update(tables.responses).set({ submittedAt: longAgo }).where(eq(tables.responses.id, oldOne.id));
      await h.db.update(tables.responses).set({ submittedAt: longAgo }).where(eq(tables.responses.id, keptOne.id));

      expect(await applyRetention(h.db)).toBe(1);
      await expectError(inbox.get(viewer, oldOne.id), "not_found");
      await expect(inbox.get(viewer, newOne.id)).resolves.toBeTruthy();
      await expect(inbox.get(viewer, keptOne.id)).resolves.toBeTruthy();
      const [file] = await h.db.select().from(tables.files).where(eq(tables.files.id, fileId));
      expect(file!.responseId).toBeNull();
      expect(await applyRetention(h.db)).toBe(0);
    });
  });
});
