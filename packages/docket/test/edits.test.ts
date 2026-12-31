import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { newId } from "@platform/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { evaluateForm } from "../src/engine";
import type { FormDefinitionInput } from "../src/schema";
import { createFormService, createInboxService, createResponseService, EDIT_DAYS, findPublishedForm, preparePublished, tables, writeReceipt, type PublishedForm } from "../src/server";
import { changedAnswers } from "../src/ui/renderer";
import { form as build, formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

describe.skipIf(!h)("respondents changing what they sent", () => {
  afterAll(() => h.drop());
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const as = (id: string) => auth.sessionFromCookie(auth.signIn(id))!;
  const [editor, admin] = [as("usr_dev_james"), as("usr_dev_maria")];
  const formsSvc = createFormService({ db: h.db, auth });
  const inbox = createInboxService({ db: h.db, auth });
  let clock = new Date();
  const svc = createResponseService({ db: h.db, billing: createMemoryBilling(), now: () => clock });
  beforeEach(() => void (clock = new Date()));
  const today = "2026-12-12";

  const fields: Parameters<typeof formInput>[0] = [
    { id: "name", type: "text", label: "Name", required: true },
    { id: "source", type: "hidden", label: "Source" },
    { id: "tel", type: "phone", label: "Phone", defaultCountry: "GB" },
    { id: "proof", type: "file", label: "Proof" },
    { id: "kids", type: "group", label: "Children", rowLabel: "{{ kid }}", fields: [{ id: "kid", type: "text", label: "Name" }, { id: "age", type: "number", label: "Age" }] },
    { id: "size", type: "calculated", label: "Letters", expr: "len(name)" },
  ];
  const docket = { statuses: ["new", "review", "panel"], outcomes: ["yes", "no"], reasonRequiredFor: [] };
  const allowed = (untilStatus?: string): Partial<FormDefinitionInput> => ({ settings: { docket, respondentEdit: { enabled: true, untilStatus } } });

  let n = 0;
  const latest = async (id: string) => (await findPublishedForm(h.db, (await formsSvc.get(editor, id)).slug))!;
  async function save(id: string, f: typeof fields, extra: Partial<FormDefinitionInput>) {
    await formsSvc.saveDraft(editor, id, formInput(f, extra), (await formsSvc.get(editor, id)).draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, id, await formsSvc.previewPublish(editor, id));
    return latest(id);
  }
  const publish = async (extra = allowed()) => save((await formsSvc.create(editor, { title: "T", slug: `edits-${++n}` })).id, fields, extra);
  async function sent(form: PublishedForm, answers: Record<string, unknown> = { name: "Ada", source: "post" }) {
    const out = await svc.submit(form, { answers, today });
    if (!out.ok) throw new Error(out.reason);
    return { id: out.id, token: out.edit?.token ?? "", edit: out.edit };
  }
  const row = async (id: string) => (await h.db.select().from(tables.responses).where(eq(tables.responses.id, id)))[0]!;
  async function upload(form: PublishedForm) {
    const id = newId("fil");
    await h.db.insert(tables.files).values({ id, workspaceId: form.workspaceId, formId: form.id, fieldId: "proof", storageKey: id, name: `${id}.pdf`, size: 1, mimeType: "application/pdf", sha256: "0" });
    return { fileId: id, name: `${id}.pdf`, size: 1, mimeType: "application/pdf" };
  }

  it("gives a link only if the form lets people, and keeps just its hash", async () => {
    expect((await sent(await publish({}))).edit).toBeNull();
    const form = await publish();
    const { token, edit } = await sent(form);
    expect(edit!.expiresAt.getTime() - clock.getTime()).toBe(EDIT_DAYS * 86_400_000);
    expect(JSON.stringify(await h.db.select().from(tables.editTokens))).not.toContain(token);
    expect(await svc.editable(form, token)).toMatchObject({ ok: true, answers: { name: "Ada" }, revision: 1 });
    expect(await svc.editable(form, "nonsense")).toEqual({ ok: false, reason: "gone", reference: null });
    expect(await svc.editable(form, "A".repeat(43))).toMatchObject({ reason: "gone" });
    expect(await svc.editable(await publish(), token)).toMatchObject({ reason: "gone" });
    clock = new Date(clock.getTime() + (EDIT_DAYS + 1) * 86_400_000);
    expect(await svc.editable(form, token)).toMatchObject({ reason: "gone" });
  });

  it("keeps the old answers as a revision, says what changed, and works things out again", async () => {
    const form = await publish();
    const { id, token } = await sent(form, { name: "Ada", source: "post", tel: "07400 123456" });
    const out = await svc.saveEdit(form, token, { answers: { name: "Grace", source: "forged", size: 99, tel: "07400 123457" }, revision: 1, today });
    expect(out).toMatchObject({ ok: true, revision: 2, changed: true });
    // What they can't see stays as it was.
    expect(await row(id)).toMatchObject({ revision: 2, status: "new", data: { name: "Grace", source: "post", size: 5, tel_e164: "+447400123457" } });
    const revisions = await inbox.revisions(editor, id);
    expect(revisions).toMatchObject([{ revision: 1, data: { name: "Ada", size: 3 }, editedBy: (await row(id)).participants[0]!.id }]);
    const { activity } = await inbox.get(editor, id);
    expect(activity.at(-1)).toMatchObject({ type: "respondent_edited", actorType: "respondent", detail: { revision: 2, fieldIds: ["name", "tel", "size"] } });
    const { body } = await inbox.exportResponses(editor, form.id, "csv");
    expect(body.split("\r\n")[0]).toContain("form_version,revision,status");
    expect(body).toMatch(/,1,2,new,/);
  });

  it("saves nothing if nothing changed, or if the answers don't pass", async () => {
    const form = await publish();
    const kids = [{ _rowId: "r1", kid: "Sam", age: 4 }];
    const { id, token } = await sent(form, { name: "Ada", kids });
    expect(await svc.saveEdit(form, token, { answers: { name: "Ada", kids: [{ age: 4, kid: "Sam", _rowId: "r1" }] }, revision: 1, today })).toMatchObject({ ok: true, changed: false, revision: 1 });
    expect(await svc.saveEdit(form, token, { answers: { name: "" }, revision: 1, today })).toMatchObject({ ok: false, reason: "invalid", errors: [{ fieldId: "name" }] });
    expect(await svc.saveEdit(form, token, { answers: { name: "x".repeat(600_000) }, revision: 1, today })).toMatchObject({ reason: "too_large" });
    expect(await inbox.revisions(editor, id)).toEqual([]);
  });

  it("stops at the stage the form says, at a decision, and when it's closed", async () => {
    const form = await publish(allowed("panel"));
    const { id, token } = await sent(form);
    const reason = async () => {
      const [seen, saved] = [await svc.editable(form, token), await svc.saveEdit(await latest(form.id), token, { answers: { name: "Late" }, revision: 1, today })];
      expect(saved.ok).toBe(false);
      expect(seen.ok ? null : seen.reason).toBe(!saved.ok && saved.reason);
      return !seen.ok && seen.reason;
    };
    await inbox.setStatus(editor, id, "review");
    expect((await svc.editable(form, token)).ok).toBe(true);
    await inbox.setStatus(editor, id, "panel");
    expect(await reason()).toBe("stage");
    await inbox.setStatus(editor, id, "new");
    await inbox.decide(editor, id, "yes", null);
    expect(await reason()).toBe("decided");
    await inbox.undoDecision(editor, id);
    await inbox.close(editor, id);
    expect(await reason()).toBe("closed");
    await inbox.reopen(editor, id);
    await inbox.redact(admin, id, { fields: ["name"], notes: false });
    expect(await reason()).toBe("redacted");
    expect(await svc.editable({ ...form, closed: true }, token)).toMatchObject({ reason: "form_closed" });
    expect((await inbox.revisions(editor, id)).length).toBe(0);
  });

  it("edits on the version that was filled in, though settings are the latest's", async () => {
    const form = await publish();
    const { id, token } = await sent(form);
    const next = await save(form.id, [{ id: "name", type: "text", label: "Name" }, { id: "extra", type: "text", label: "Extra", required: true }], allowed());
    expect(next.version).toBe(2);
    const seen = await svc.editable(next, token);
    expect(seen.ok && seen.form.version).toBe(1);
    expect(await svc.saveEdit(next, token, { answers: { name: "Bo", extra: "x", tel: "07400 123456" }, revision: 1, today })).toMatchObject({ ok: true });
    expect(await row(id)).toMatchObject({ formVersion: 1, data: { name: "Bo", tel: "07400 123456" } });
    expect((await row(id)).data).not.toHaveProperty("extra");
    // Turned off, or the stage they're at taken out.
    const off = await save(form.id, [{ id: "name", type: "text", label: "Name" }], { settings: { docket } });
    expect(await svc.editable(off, token)).toMatchObject({ reason: "gone" });
    await inbox.setStatus(editor, id, "review");
    const fewer = await save(form.id, [{ id: "name", type: "text", label: "Name" }], { settings: { docket: { ...docket, statuses: ["new", "panel"] }, respondentEdit: { enabled: true, untilStatus: "panel" } } });
    expect((await svc.editable(fewer, token)).ok).toBe(true);
  });

  it("attaches new files and lets go of ones taken out", async () => {
    const form = await publish();
    const [a, b] = [await upload(form), await upload(form)];
    const { id, token } = await sent(form, { name: "Ada", proof: [a] });
    expect(await svc.saveEdit(form, token, { answers: { name: "Ada", proof: [b] }, revision: 1, today })).toMatchObject({ ok: true });
    const files = await h.db.select().from(tables.files).where(eq(tables.files.formId, form.id));
    expect(Object.fromEntries(files.map((f) => [f.id, f.responseId]))).toEqual({ [a.fileId]: null, [b.fileId]: id });
    expect(await svc.saveEdit(form, token, { answers: { name: "Ada", proof: [{ ...a, fileId: "fil_other" }] }, revision: 2, today })).toMatchObject({ reason: "invalid", errors: [{ code: "file_unavailable" }] });
  });

  it("takes one of two edits at once, and never one after an owner's decision", async () => {
    const form = await publish();
    const { id, token } = await sent(form);
    const both = await Promise.all(["B", "C"].map((name) => svc.saveEdit(form, token, { answers: { name }, revision: 1, today })));
    expect(both.map((o) => (o.ok ? "ok" : o.reason)).sort()).toEqual(["ok", "stale"]);
    expect((await row(id)).revision).toBe(2);

    // The owner has it locked. The edit waits, and then finds that it's been decided.
    let edit: ReturnType<typeof svc.saveEdit>;
    await h.db.transaction(async (tx) => {
      await tx.select().from(tables.responses).where(eq(tables.responses.id, id)).for("update");
      edit = svc.saveEdit(form, token, { answers: { name: "D" }, revision: 2, today });
      await new Promise((r) => setTimeout(r, 100));
      await tx.update(tables.responses).set({ outcome: "yes" }).where(eq(tables.responses.id, id));
    });
    expect(await edit!).toEqual({ ok: false, reason: "decided" });
    expect((await inbox.revisions(editor, id)).length).toBe(1);
  });

  it("shows the difference as people read it", async () => {
    const form = await publish();
    const prepared = preparePublished(form.id, form.version, form.definition);
    const read = (data: Record<string, unknown>) => evaluateForm(prepared, data, { today });
    const kid = (_rowId: string, kid: string, age: number) => ({ _rowId, kid, age });
    expect(changedAnswers(prepared, read({ name: "Ada", kids: [kid("a", "Sam", 4), kid("b", "Jo", 6)] }), read({ name: "Ada", tel: "1234567", kids: [kid("b", "Jo", 7)] }))).toEqual([
      { id: "tel", label: "Phone", before: "Not answered", after: "1234567" },
      { id: "age", label: "Jo: Age", before: "6", after: "7" },
      { id: "kid", label: "Sam: Name", before: "Sam", after: "Not answered" },
      { id: "age", label: "Sam: Age", before: "4", after: "Not answered" },
    ]);
  });

  it("goes in the emailed copy", () => {
    const definition = build([{ id: "email", type: "email", label: "Email" }], { settings: { receipt: { email: { fieldId: "email" } } } });
    const about = { id: "rsp_0000000000000001", data: { email: "a@example.test" }, submittedAt: clock };
    const mail = writeReceipt({ id: "frm_mail", version: 1, definition }, about, "https://x.test/f/a/edit/tok")!;
    expect(mail.text).toContain("https://x.test/f/a/edit/tok");
    expect(mail.html).toContain('href="https://x.test/f/a/edit/tok"');
    expect(writeReceipt({ id: "frm_mail", version: 1, definition }, about)!.text).not.toContain("change your answers");
  });
});
