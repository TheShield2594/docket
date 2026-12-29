import { AccessDenied, createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { newId } from "@platform/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evaluateForm } from "../src/engine";
import { heldFields, redactionReach, withoutAnswers } from "../src/engine/redact";
import { createFormService, createInboxService, createResponseService, findPublishedForm, preparePublished, tables } from "../src/server";
import { markRedacted, receiptSections, teamItems, type ReceiptItem } from "../src/ui/renderer/receipt-text";
import { form as buildForm, formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;
const today = "2026-12-12";
type Fields = Parameters<typeof buildForm>[0];

const fields = [
  { id: "name", type: "text", label: "Name" },
  { id: "kids", type: "checkbox", label: "Children?" },
  { id: "school", type: "text", label: "School", visibleIf: "kids" },
  { id: "pet", type: "single_choice", label: "Pet", allowOther: true, options: [{ value: "cat", label: "Cat" }] },
  { id: "a", type: "number", label: "A" },
  { id: "b", type: "number", label: "B" },
  { id: "greeting", type: "calculated", label: "Greeting", expr: '"Dear " + name' },
  { id: "loud", type: "calculated", label: "Loud", expr: 'greeting + "!"', display: "hidden" },
  { id: "total", type: "calculated", label: "Total", expr: "a + b" },
  { id: "people", type: "group", label: "People", rowLabel: "{{ who }}", fields: [{ id: "who", type: "text", label: "Who" }, { id: "age", type: "number", label: "Age" }, { id: "proof", type: "file", label: "Proof" }] },
  { id: "oldest", type: "calculated", label: "Oldest", expr: "max(people.age)" },
  { id: "scan", type: "file", label: "Scan" },
] as unknown as Fields;
const data = {
  name: "Ada-secret", kids: true, school: "Hill", pet: "_other", pet_other: "Newt-secret", a: 1, b: 2,
  greeting: "Dear Ada-secret", loud: "Dear Ada-secret!", total: 3,
  people: [{ _rowId: "r1", who: "Bo-secret", age: 7 }, { _rowId: "r2", who: "Cy-secret", age: 9 }], oldest: 9,
};

describe("what a redaction reaches", () => {
  const prepared = preparePublished("frm_x", 1, buildForm(fields));
  it("takes calculated values with it, through others and groups", () => {
    expect([...redactionReach(prepared, ["name"])].sort()).toEqual(["greeting", "loud", "name"]);
    expect([...redactionReach(prepared, ["age"])].sort()).toEqual(["age", "oldest"]);
    expect([...redactionReach(prepared, ["people"])].sort()).toEqual(["age", "oldest", "people", "proof", "who"]);
  });
  it("finds and removes answers, in rows too, without touching the rest", () => {
    expect(heldFields(prepared, [{ a: 1 }, { people: [{ _rowId: "r", age: 3 }] }])).toEqual(["a", "people", "age"]);
    const left = withoutAnswers(prepared, data, new Set(["pet", "who"]));
    expect(left).toEqual({ ...Object.fromEntries(Object.entries(data).filter(([k]) => !k.startsWith("pet"))), people: [{ _rowId: "r1", age: 7 }, { _rowId: "r2", age: 9 }] });
    expect(data.pet_other).toBe("Newt-secret");
  });
  it("shows the rest as it was stored", () => {
    const show = (ids: string[]) => {
      const reach = redactionReach(prepared, ids);
      const state = evaluateForm(prepared, withoutAnswers(prepared, data, reach), { today, redacted: [...reach] });
      return { state, items: markRedacted([...receiptSections(prepared, state).flatMap((s) => s.items), ...teamItems(prepared, state, [...reach])], [...reach]) };
    };
    const text = (items: ReceiptItem[], id: string) => items.flatMap((i) => (i.id === id ? ["text" in i ? i.text : i.rows.map((r) => r.name)] : []))[0];
    // "school" was only asked because of "kids", and is still there.
    const one = show(["kids", "name", "a", "who"]);
    expect(text(one.items, "kids")).toBe("Redacted");
    expect(text(one.items, "school")).toBe("Hill");
    expect(text(one.items, "greeting")).toBe("Redacted");
    expect(text(one.items, "loud")).toBe("Redacted");
    expect(text(one.items, "total")).toBe("Redacted");
    expect(text(one.items, "oldest")).toBe("9");
    expect(text(one.items, "people")).toEqual(["People 1", "People 2"]);
    expect(text(show(["people"]).items, "people")).toBe("Redacted");
  });
  it("shows a page and section that only depended on a redacted answer", () => {
    const def = buildForm([{ id: "k", type: "checkbox", label: "K" }]);
    def.pages.push({ id: "p2", title: "Two", visibleIf: "k", sections: [{ id: "s2", visibleIf: "k", fields: [{ id: "more", type: "text", label: "More" }] }] } as never);
    const form = preparePublished("frm_y", 1, def);
    expect(receiptSections(form, evaluateForm(form, { more: "Yes" }, { today }))).toHaveLength(1);
    expect(receiptSections(form, evaluateForm(form, { more: "Yes" }, { today, redacted: ["k"] })).at(-1)!.items[0]).toMatchObject({ id: "more", text: "Yes" });
  });
});

describe.skipIf(!h)("redacting a response", () => {
  afterAll(() => h.drop());
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const as = (id: string) => auth.sessionFromCookie(auth.signIn(id))!;
  const [admin, editor] = [as("usr_dev_maria"), as("usr_dev_james")];
  let inbox: ReturnType<typeof createInboxService>;
  let n = 0;
  beforeAll(() => {
    inbox = createInboxService({ db: h.db, auth });
  });

  /** A response with an earlier revision, two files, a decision and a note. */
  async function make() {
    const forms = createFormService({ db: h.db, auth });
    const slug = `redact-${++n}`;
    const f = await forms.create(editor, { title: "F", slug });
    await forms.saveDraft(editor, f.id, formInput(fields as never, { title: "F" }), f.draftUpdatedAt.toISOString());
    await forms.publish(editor, f.id, await forms.previewPublish(editor, f.id));
    const form = (await findPublishedForm(h.db, slug))!;
    const file = async (fieldId: string, name: string) => {
      const id = newId("fil");
      await h.db.insert(tables.files).values({ id, workspaceId: form.workspaceId, formId: form.id, fieldId, storageKey: id, name, size: 1, mimeType: "application/pdf", sha256: "x" });
      return { fileId: id, name, size: 1, mimeType: "application/pdf" };
    };
    const [scan, proof] = [await file("scan", "scan-secret.pdf"), await file("proof", "proof-secret.pdf")];
    const answers = { ...data, scan: [scan], people: [{ ...data.people[0]!, proof: [proof] }, data.people[1]!] };
    const out = await createResponseService({ db: h.db, billing: createMemoryBilling() }).submit(form, { answers, today });
    if (!out.ok) throw new Error(JSON.stringify(out));
    await h.db.insert(tables.responseRevisions).values({ responseId: out.id, revision: 1, data: { ...data, name: "Old-secret" } });
    await inbox.decide(editor, out.id, "approved", "Fine");
    await inbox.assign(editor, out.id, editor.user.id);
    await inbox.addNote(editor, out.id, "Rang Ada-secret");
    return { id: out.id, form, scan, proof };
  }
  const row = async (id: string) => (await h.db.select().from(tables.responses).where(eq(tables.responses.id, id)))[0]!;
  const log = (id: string) => h.db.select().from(tables.responseActivity).where(eq(tables.responseActivity.responseId, id)).orderBy(tables.responseActivity.at, tables.responseActivity.id);
  /** Everything kept about the response, as text. */
  const everything = async (id: string) => {
    const parts = await Promise.all([
      h.db.execute(sql`select * from docket_responses where id = ${id}`),
      h.db.execute(sql`select * from docket_response_revisions where response_id = ${id}`),
      h.db.execute(sql`select * from docket_response_notes where response_id = ${id}`),
      h.db.execute(sql`select * from docket_response_activity where response_id = ${id}`),
      h.db.execute(sql`select * from docket_files where response_id = ${id}`),
    ]);
    return JSON.stringify(parts.map((p) => (p as { rows?: unknown }).rows ?? p));
  };

  it("leaves no trace of anything with \"all\", and keeps the rest of the record", async () => {
    const { id, scan } = await make();
    const [before, history] = [await row(id), await log(id)];
    expect(await everything(id)).toContain("secret");
    const plan = await inbox.redactionPlan(admin, id, { fields: "all", notes: true });
    expect(plan.files.map((f) => f.name).sort()).toEqual(["proof-secret.pdf", "scan-secret.pdf"]);
    expect(plan.inGroups.map((f) => f.id)).toEqual(["who", "age", "proof"]);
    expect(await inbox.redact(admin, id, { fields: "all", notes: true })).toEqual(plan);

    expect(await everything(id)).not.toContain("secret");
    const after = await row(id);
    expect(after).toMatchObject({ data: {}, status: before.status, outcome: "approved", outcomeReason: "Fine", assigneeId: editor.user.id, submittedAt: before.submittedAt, revision: before.revision });
    expect(after.redactedFields).toEqual(plan.fields.map((f) => f.id));
    const now = await log(id);
    expect(now.slice(0, -1)).toEqual(history);
    expect(now.at(-1)).toMatchObject({ type: "redacted", actorId: admin.user.id, detail: { fieldIds: after.redactedFields, notes: true } });
    // The next clean-up takes the files.
    const [file] = await h.db.select().from(tables.files).where(eq(tables.files.id, scan.fileId));
    expect(file).toMatchObject({ responseId: null, createdAt: new Date(0) });
    await expect(inbox.redact(admin, id, { fields: "all", notes: true })).rejects.toMatchObject({ code: "conflict" });
  });

  it("takes only what's chosen, from revisions and rows too, and says so in exports", async () => {
    const { id, form, proof, scan } = await make();
    const plan = await inbox.redact(admin, id, { fields: ["name", "who", "proof"] });
    expect(plan.fields).toEqual([
      { id: "name", label: "Name", group: null, because: false },
      { id: "greeting", label: "Greeting", group: null, because: true },
      { id: "loud", label: "Loud", group: null, because: true },
      { id: "who", label: "Who", group: "People", because: false },
      { id: "proof", label: "Proof", group: "People", because: false },
    ]);
    expect(plan.files).toEqual([{ id: proof.fileId, name: "proof-secret.pdf" }]);
    const said = await everything(id);
    for (const gone of ["Ada-secret!", "Old-secret", "Bo-secret", "proof-secret"]) expect(said).not.toContain(gone);
    const after = await row(id);
    expect(after.data).toMatchObject({ pet_other: "Newt-secret", scan: [scan], people: [{ _rowId: "r1", age: 7 }, { _rowId: "r2", age: 9 }], total: 3 });
    // The notes weren't asked for.
    expect((await inbox.get(admin, id)).notes[0]!.body).toBe("Rang Ada-secret");

    const csv = (await inbox.exportResponses(editor, form.id, "csv")).body.split("\r\n");
    const cells = csv[1]!.split(",");
    expect(cells[csv[0]!.split(",").indexOf("redacted_fields")]).toBe('"name; greeting; loud; who; proof"');
    expect(cells[csv[0]!.split(",").indexOf("name")]).toBe("");
    const json = JSON.parse((await inbox.exportResponses(editor, form.id, "json")).body) as { responses: { meta: { redactedFields: string[] } }[] };
    expect(json.responses[0]!.meta.redactedFields).toEqual(after.redactedFields);

    // More can go later, and what went before stays marked.
    await inbox.redact(admin, id, { fields: ["people"] });
    expect((await row(id)).redactedFields).toEqual(["name", "greeting", "loud", "who", "proof", "people", "oldest"]);
  });

  it("can blank just the notes", async () => {
    const { id } = await make();
    const { data: before } = await row(id);
    await inbox.redact(admin, id, { fields: [], notes: true });
    expect((await inbox.get(admin, id)).notes[0]!.body).toBe("[redacted]");
    expect((await row(id)).data).toEqual(before);
    expect((await log(id)).at(-1)).toMatchObject({ detail: { fieldIds: [], notes: true } });
  });

  it("is for admins, on real questions of a response here", async () => {
    const { id } = await make();
    for (const run of [inbox.redact, inbox.redactionPlan]) {
      await expect(run(editor, id, { fields: "all" })).rejects.toBeInstanceOf(AccessDenied);
      await expect(run(admin, "rsp_nope", { fields: "all" })).rejects.toMatchObject({ code: "not_found" });
      await expect(run(admin, id, { fields: ["nope"] })).rejects.toMatchObject({ code: "invalid" });
    }
    await expect(inbox.redact(admin, id, { fields: [] })).rejects.toMatchObject({ code: "conflict" });
    expect((await row(id)).data).toMatchObject({ name: "Ada-secret" });
  });
});
