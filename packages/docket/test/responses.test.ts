import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { newId } from "@platform/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormDefinitionInput } from "../src/schema";
import {
  createFormService,
  createResponseService,
  findPublishedForm,
  MAX_ANSWERS_BYTES,
  responseReference,
  tables,
  type PublishedForm,
} from "../src/server";
import { formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

describe("response references", () => {
  it("are the last eight characters of the ID, split in two", () => {
    expect(responseReference("rsp_01JFA8ZK4Q7F3K9Q2M")).toBe("7F3K-9Q2M");
  });
});

describe.skipIf(!h)("response service", () => {
  afterAll(() => h.drop());

  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const editor = auth.sessionFromCookie(auth.signIn("usr_dev_james"))!;
  const formsSvc = createFormService({ db: h.db, auth });
  let clock = new Date("2026-12-12T10:00:00Z");
  const svc = createResponseService({ db: h.db, billing: createMemoryBilling(), now: () => clock });
  const today = "2026-12-12";
  beforeEach(() => {
    clock = new Date("2026-12-12T10:00:00Z");
  });

  type Fields = Parameters<typeof formInput>[0];
  let n = 0;
  async function publish(fields: Fields, extra: Partial<FormDefinitionInput> = {}, slug = `form-${++n}`): Promise<PublishedForm> {
    const f = await formsSvc.create(editor, { title: "T", slug });
    await formsSvc.saveDraft(editor, f.id, formInput(fields, extra), f.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, f.id, await formsSvc.previewPublish(editor, f.id));
    return (await findPublishedForm(h.db, slug))!;
  }
  async function republish(form: PublishedForm, fields: Fields, extra: Partial<FormDefinitionInput> = {}) {
    const row = await formsSvc.get(editor, form.id);
    await formsSvc.saveDraft(editor, form.id, formInput(fields, extra), row.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, form.id, await formsSvc.previewPublish(editor, form.id));
    return (await findPublishedForm(h.db, (await formsSvc.get(editor, form.id)).slug))!;
  }
  async function upload(form: PublishedForm, fieldId: string, name = "a.pdf") {
    const id = newId("fil");
    await h.db.insert(tables.files).values({
      id,
      workspaceId: form.workspaceId,
      formId: form.id,
      fieldId,
      storageKey: `docket/${form.workspaceId}/${id.toLowerCase()}`,
      name,
      size: 10,
      mimeType: "application/pdf",
      sha256: "0".repeat(64),
    });
    return { fileId: id, name, size: 10, mimeType: "application/pdf" };
  }
  const response = async (id: string) => (await h.db.select().from(tables.responses).where(eq(tables.responses.id, id)))[0];
  const fileRow = async (id: string) => (await h.db.select().from(tables.files).where(eq(tables.files.id, id)))[0]!;
  const activity = (id: string) => h.db.select().from(tables.responseActivity).where(eq(tables.responseActivity.responseId, id));
  const tokens = (id: string) => h.db.select().from(tables.resumeTokens).where(eq(tables.resumeTokens.responseId, id));

  const basic: Fields = [
    { id: "name", type: "text", label: "Name", required: true },
    { id: "has_pet", type: "checkbox", label: "Pet?" },
    { id: "pet", type: "text", label: "Pet name", visibleIf: "has_pet == true" },
    { id: "double", type: "calculated", label: "Double", expr: "len(name) * 2" },
  ];

  describe("submit", () => {
    it("saves what the engine kept, at the first stage, with a participant and a history entry", async () => {
      const form = await publish(basic);
      const out = await svc.submit(form, { answers: { name: "Ada", has_pet: false, pet: "Rex", double: 999, junk: 1 }, today });
      if (!out.ok) throw new Error(out.reason);
      expect(out.id).toMatch(/^rsp_/);
      expect(out.reference).toBe(responseReference(out.id));
      expect(out.overLimit).toBe(false);

      const row = (await response(out.id))!;
      expect(row).toMatchObject({
        state: "submitted",
        status: "new",
        formVersion: 1,
        workspaceId: form.workspaceId,
        data: { name: "Ada", has_pet: false, double: 6 },
        submittedAt: clock,
        overLimit: false,
      });
      expect(row.participants).toEqual([{ id: expect.stringMatching(/^prt_/), role: "respondent", userId: null, email: null, fieldScope: null }]);
      const log = await activity(out.id);
      expect(log).toMatchObject([{ type: "submitted", actorType: "respondent", actorId: row.participants[0]!.id, detail: { formVersion: 1, status: "new" } }]);
    });

    it("refuses answers that don't pass and saves nothing", async () => {
      const form = await publish(basic);
      const out = await svc.submit(form, { answers: {}, today });
      expect(out).toMatchObject({ ok: false, reason: "invalid", errors: [{ fieldId: "name", code: "required" }] });
      expect(await h.db.select().from(tables.responses).where(eq(tables.responses.formId, form.id))).toEqual([]);
    });

    it("refuses oversized answers", async () => {
      const form = await publish(basic);
      expect(await svc.submit(form, { answers: { name: "x".repeat(MAX_ANSWERS_BYTES) }, today })).toEqual({ ok: false, reason: "too_large" });
      expect(await svc.saveProgress(form, { answers: { name: "x".repeat(MAX_ANSWERS_BYTES) }, today })).toEqual({ ok: false, reason: "too_large" });
    });

    it("uses the form's own first stage", async () => {
      const form = await publish(basic, { settings: { docket: { statuses: ["received", "checking"] } } });
      const out = await svc.submit(form, { answers: { name: "Ada" }, today });
      expect((await response((out as { id: string }).id))!.status).toBe("received");
    });

    it("still saves responses past a plan limit, flags them and notes it for the owner", async () => {
      const limited = createResponseService({ db: h.db, billing: createMemoryBilling({ limits: { "docket.responses": 1 } }) });
      const form = await publish(basic);
      const first = await limited.submit(form, { answers: { name: "A" }, today });
      const second = await limited.submit(form, { answers: { name: "B" }, today });
      expect(first).toMatchObject({ ok: true, overLimit: false });
      expect(second).toMatchObject({ ok: true, overLimit: true });
      const id = (second as { id: string }).id;
      expect(await response(id)).toMatchObject({ state: "submitted", overLimit: true, data: { name: "B" } });
      expect((await activity(id)).map((a) => [a.type, a.actorType])).toEqual(
        expect.arrayContaining([
          ["submitted", "respondent"],
          ["over_limit", "system"],
        ]),
      );
    });
  });

  it("takes a response as usual when usage can't be reported", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const away = createResponseService({ db: h.db, billing: { ...createMemoryBilling(), recordUsage: () => Promise.reject(new Error("Billing is away.")) } });
    expect(await away.submit(await publish(basic), { answers: { name: "A" }, today })).toMatchObject({ ok: true, overLimit: false });
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
  });

  describe("files on submit", () => {
    const fileFields: Fields = [
      { id: "proof", type: "file", label: "Proof", maxFiles: 5 },
      { id: "kids", type: "group", label: "Kids", fields: [{ id: "kid_doc", type: "file", label: "Doc" }] },
    ];

    it("attaches this form's uploads, trusting the stored name and size over the browser's", async () => {
      const form = await publish(fileFields);
      const a = await upload(form, "proof", "pay slip.pdf");
      const k = await upload(form, "kid_doc");
      const out = await svc.submit(form, {
        answers: { proof: [{ ...a, name: "renamed.exe", size: 1 }], kids: [{ _rowId: "r1", kid_doc: [k] }] },
        today,
      });
      if (!out.ok) throw new Error(JSON.stringify(out));
      expect((await response(out.id))!.data).toEqual({ proof: [a], kids: [{ _rowId: "r1", kid_doc: [k] }] });
      expect((await fileRow(a.fileId)).responseId).toBe(out.id);
      expect((await fileRow(k.fileId)).responseId).toBe(out.id);

      // Already attached: can't be claimed by another response.
      const again = await svc.submit(form, { answers: { proof: [a] }, today });
      expect(again).toMatchObject({ ok: false, reason: "invalid", errors: [{ key: "proof", code: "file_unavailable", message: '"pay slip.pdf" is no longer available. Remove it and upload it again.' }] });
    });

    it("refuses uploads that are another form's, another question's, unknown or listed twice", async () => {
      const form = await publish(fileFields);
      const elsewhere = await upload(await publish(fileFields), "proof");
      const wrongField = await upload(form, "kid_doc");
      const twice = await upload(form, "proof");
      const unknown = { fileId: newId("fil"), name: "ghost.pdf", size: 1, mimeType: "application/pdf" };
      const out = await svc.submit(form, {
        answers: { proof: [elsewhere, wrongField, twice, twice], kids: [{ _rowId: "r1" }, { _rowId: "r2", kid_doc: [unknown] }] },
        today,
      });
      expect(out.ok).toBe(false);
      const errors = (out as { errors: { key: string; rowIndex?: number; rowId?: string }[] }).errors;
      expect(errors.map((e) => e.key)).toEqual(["proof", "proof", "proof", "kids[1].kid_doc"]);
      expect(errors[3]).toMatchObject({ rowIndex: 1, rowId: "r2" });
      expect((await fileRow(twice.fileId)).responseId).toBeNull();
    });
  });

  describe("save and resume", () => {
    const twoPages: Partial<FormDefinitionInput> = {
      pages: [
        { id: "about", sections: [{ id: "s1", fields: basic }] },
        { id: "more", sections: [{ id: "s2", fields: [{ id: "proof", type: "file", label: "Proof" }] }] },
      ],
    };

    it("stores a partial response and only a hash of the link's token", async () => {
      const form = await publish([], twoPages);
      const saved = await svc.saveProgress(form, { answers: { name: "Ad", has_pet: false, pet: "Rex" }, lastPageId: "more", today });
      if (!saved.ok) throw new Error(saved.reason);
      expect(saved.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(saved.expiresAt).toEqual(new Date("2027-01-11T10:00:00Z"));

      const resumed = (await svc.resume(form, saved.token))!;
      expect(resumed).toMatchObject({ answers: { name: "Ad", has_pet: false, double: 4 }, lastPageId: "more", expiresAt: saved.expiresAt });
      const row = (await response(resumed.responseId))!;
      expect(row).toMatchObject({ state: "partial", status: null, submittedAt: null });
      const [stored] = await tokens(row.id);
      expect(stored!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored!.tokenHash).not.toContain(saved.token);
      expect(await activity(row.id)).toEqual([]);
    });

    it("updates the same attempt when saved again, extending the link", async () => {
      const form = await publish([], twoPages);
      const first = (await svc.saveProgress(form, { answers: { name: "A" }, today })) as { token: string };
      clock = new Date("2026-12-20T10:00:00Z");
      const second = await svc.saveProgress(form, { answers: { name: "Ab" }, token: first.token, lastPageId: "nope", today });
      expect(second).toMatchObject({ ok: true, token: first.token, expiresAt: new Date("2027-01-19T10:00:00Z") });
      const resumed = (await svc.resume(form, first.token))!;
      expect(resumed).toMatchObject({ answers: { name: "Ab" }, lastPageId: null });
      expect(await tokens(resumed.responseId)).toHaveLength(1);

      // A token that isn't live starts a new attempt.
      const fresh = (await svc.saveProgress(form, { answers: { name: "C" }, token: "x".repeat(43), today })) as { token: string };
      expect(fresh.token).not.toBe(first.token);
      expect((await svc.resume(form, fresh.token))!.responseId).not.toBe(resumed.responseId);
    });

    it("can't be used when the form turns it off", async () => {
      const form = await publish(basic, { settings: { saveAndResume: { enabled: false } } });
      expect(await svc.saveProgress(form, { answers: {}, today })).toEqual({ ok: false, reason: "disabled" });
    });

    it("only opens live links for the same form's unfinished responses", async () => {
      const form = await publish([], twoPages);
      const other = await publish([], twoPages);
      const { token } = (await svc.saveProgress(form, { answers: { name: "A" }, today })) as { token: string };
      expect(await svc.resume(form, "short")).toBeNull();
      expect(await svc.resume(form, "y".repeat(43))).toBeNull();
      expect(await svc.resume(other, token)).toBeNull();
      clock = new Date("2027-01-11T10:00:00Z");
      expect(await svc.resume(form, token)).toBeNull();
    });

    it("keeps uploads with the saved attempt, leaving out ones that aren't valid", async () => {
      const form = await publish([], twoPages);
      const mine = await upload(form, "proof");
      const foreign = await upload(await publish([], twoPages), "proof");
      const saved = (await svc.saveProgress(form, { answers: { proof: [mine, foreign] }, today })) as { token: string };
      const resumed = (await svc.resume(form, saved.token))!;
      expect(resumed.answers).toEqual({ double: 0, proof: [mine] });
      expect((await fileRow(mine.fileId)).responseId).toBe(resumed.responseId);
      expect((await fileRow(foreign.fileId)).responseId).toBeNull();

      // Removed from the answers on the next save: detached, so the upload clean-up removes it.
      await svc.saveProgress(form, { answers: {}, token: saved.token, today });
      expect((await fileRow(mine.fileId)).responseId).toBeNull();
    });

    it("submits the saved attempt itself, against the latest version, and the link stops working", async () => {
      let form = await publish([], twoPages);
      const kept = await upload(form, "proof");
      const dropped = await upload(form, "proof");
      const saved = (await svc.saveProgress(form, { answers: { name: "Ada", proof: [kept, dropped] }, today })) as { token: string };
      const { responseId } = (await svc.resume(form, saved.token))!;
      const startedAt = (await response(responseId))!.startedAt;

      form = await republish(form, [], { ...twoPages, title: "Renamed" });
      expect(form.version).toBe(2);
      clock = new Date("2026-12-13T09:00:00Z");
      const out = await svc.submit(form, { answers: { name: "Ada", proof: [kept] }, resumeToken: saved.token, today });
      expect(out).toMatchObject({ ok: true, id: responseId });
      expect(await response(responseId)).toMatchObject({ state: "submitted", formVersion: 2, startedAt, submittedAt: clock, data: { name: "Ada", proof: [kept] } });
      expect((await fileRow(kept.fileId)).responseId).toBe(responseId);
      expect((await fileRow(dropped.fileId)).responseId).toBeNull();
      expect(await tokens(responseId)).toEqual([]);
      expect(await svc.resume(form, saved.token)).toBeNull();
    });
  });

  describe("hidden fields", () => {
    const fields: Fields = [
      { id: "name", type: "text", label: "Name" },
      { id: "source", type: "hidden", label: "Source", prefill: { param: "utm_source" } },
      { id: "campaign", type: "hidden", label: "Campaign" },
    ];

    it("notes which answers came from the link, through saving, resuming and submitting", async () => {
      const form = await publish(fields);
      const saved = (await svc.saveProgress(form, { answers: { name: "Ada", source: "newsletter" }, today })) as { token: string };
      const resumed = (await svc.resume(form, saved.token))!;
      expect(resumed.answers).toMatchObject({ name: "Ada", source: "newsletter" });
      expect((await response(resumed.responseId))!.prefilledFields).toEqual(["source"]);

      const out = await svc.submit(form, { answers: { ...resumed.answers, campaign: "  spring\nsale " }, resumeToken: saved.token, today });
      if (!out.ok) throw new Error(out.reason);
      expect(await response(out.id)).toMatchObject({ data: { name: "Ada", source: "newsletter", campaign: "spring sale" }, prefilledFields: ["source", "campaign"] });
    });

    it("notes nothing when the link had nothing", async () => {
      const out = await svc.submit(await publish(fields), { answers: { name: "Ada" }, today });
      if (!out.ok) throw new Error(out.reason);
      expect((await response(out.id))!.prefilledFields).toEqual([]);
    });
  });

  describe("clean-up", () => {
    it("removes expired links and their unfinished responses, detaching their uploads", async () => {
      const form = await publish([{ id: "name", type: "text", label: "Name" }, { id: "proof", type: "file", label: "Proof" }], {
        settings: { saveAndResume: { expiresDays: 1 } },
      });
      const f = await upload(form, "proof");
      const old = (await svc.saveProgress(form, { answers: { proof: [f] }, today })) as { token: string };
      const oldId = (await svc.resume(form, old.token))!.responseId;
      const submitted = (await svc.submit(form, { answers: { name: "S" }, today })) as { id: string };
      clock = new Date("2026-12-13T09:00:00Z");
      const live = (await svc.saveProgress(form, { answers: { name: "L" }, today })) as { token: string };

      clock = new Date("2026-12-13T10:00:00Z");
      const removed = await svc.removeAbandoned();
      expect(removed.tokens).toBeGreaterThanOrEqual(1);
      expect(removed.responses).toBeGreaterThanOrEqual(1);
      expect(await response(oldId)).toBeUndefined();
      expect((await fileRow(f.fileId)).responseId).toBeNull();
      expect(await response(submitted.id)).toBeDefined();
      expect(await svc.resume(form, live.token)).not.toBeNull();
      expect(await svc.removeAbandoned()).toEqual({ tokens: 0, responses: 0 });
    });
  });
});
