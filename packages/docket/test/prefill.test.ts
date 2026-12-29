import { createHmac } from "node:crypto";
import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { linkable, lockedAnswers, prefillAnswers, prefilledFields, prefillParams, withLocked, type PreparedForm, type PrefillSources } from "../src/engine";
import type { FormDefinitionInput } from "../src/schema";
import { createFormService, createResponseService, findPublishedForm, readSigned, signAnswers, signedAnswers, tables, type PublishedForm } from "../src/server";
import { validateFormDefinition } from "../src/validate";
import { formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const today = "2026-12-12";
type Fields = Parameters<typeof formInput>[0];
function prepare(fields: Fields): PreparedForm {
  const out = validateFormDefinition(formInput(fields));
  if (!out.ok) throw new Error(JSON.stringify(out.errors));
  return { definition: out.definition, index: out.index, order: out.order };
}
const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
const from = (fields: Fields, sources: PrefillSources) => prefillAnswers(prepare(fields), sources, { today });
const every = { prefill: { param: "x" } };

describe("answers from a link", () => {
  it.each<[string, Fields[number], string | string[], unknown]>([
    ["text", { id: "f", type: "text", label: "F", ...every }, "  Ada ", "Ada"],
    ["text that's too long", { id: "f", type: "text", label: "F", maxLength: 2, ...every }, "Ada", undefined],
    ["a number", { id: "f", type: "number", label: "F", ...every }, "12.5", 12.5],
    ["a number that isn't", { id: "f", type: "number", label: "F", ...every }, "1e3", undefined],
    ["a number out of range", { id: "f", type: "number", label: "F", max: 5, ...every }, "6", undefined],
    ["an email", { id: "f", type: "email", label: "F", ...every }, "ada@example.org", "ada@example.org"],
    ["an email that isn't", { id: "f", type: "email", label: "F", ...every }, "ada", undefined],
    ["a date", { id: "f", type: "date", label: "F", min: "today()", ...every }, "2026-12-13", "2026-12-13"],
    ["a date that's too early", { id: "f", type: "date", label: "F", min: "today()", ...every }, "2026-12-11", undefined],
    ["a time", { id: "f", type: "time", label: "F", ...every }, "09:30", "09:30"],
    ["a rating", { id: "f", type: "rating", label: "F", ...every }, "4", 4],
    ["an option", { id: "f", type: "dropdown", label: "F", options, ...every }, "b", "b"],
    ["an option's label", { id: "f", type: "dropdown", label: "F", options, ...every }, "B", undefined],
    ["Other", { id: "f", type: "single_choice", label: "F", options, allowOther: true, ...every }, "_other", undefined],
    ["several options", { id: "f", type: "multi_choice", label: "F", options, ...every }, "b, a,b", ["b", "a"]],
    ["several options, apart", { id: "f", type: "multi_choice", label: "F", options, ...every }, ["a", "b"], ["a", "b"]],
    ["several options, one unknown", { id: "f", type: "multi_choice", label: "F", options, ...every }, "a,z", undefined],
    ["a tick", { id: "f", type: "checkbox", label: "F", ...every }, "true", true],
    ["no tick", { id: "f", type: "checkbox", label: "F", ...every }, "false", false],
    ["a tick that isn't", { id: "f", type: "checkbox", label: "F", ...every }, "yes", undefined],
    ["a box that has to be ticked", { id: "f", type: "checkbox", label: "F", required: true, ...every }, "true", undefined],
    ["a signature", { id: "f", type: "signature", label: "F", ...every }, "Ada", undefined],
    ["nothing", { id: "f", type: "text", label: "F", ...every }, " ", undefined],
  ])("takes %s only if the question would", (_name, field, given, expected) => {
    expect(from([field], { params: { x: given } }).f).toEqual(expected);
  });

  it("needs the question to ask for it, outside any group", () => {
    const fields: Fields = [
      { id: "a", type: "text", label: "A" },
      { id: "g", type: "group", label: "G", fields: [{ id: "b", type: "text", label: "B", ...every }] },
    ];
    expect(from(fields, { params: { a: "1", x: "1" }, signed: { a: "1", b: "1" } })).toEqual({});
  });

  it("tries the next source when one's answer isn't accepted", () => {
    expect(from([{ id: "mail", type: "email", label: "M", prefill: { param: "m", user: "email" } }], { params: { m: "bad" }, user: { email: "me@example.org", name: "Me" } })).toEqual({ mail: "me@example.org" });
  });

  it("keeps to rules and limits that need no other answer, and leaves the rest for later", () => {
    const rule = (expr: string): Fields => [{ id: "a", type: "number", label: "A", ...every, visibleIf: "b == 1", validations: [{ expr, message: "No." }] }, { id: "b", type: "number", label: "B" }];
    expect(from(rule("a > 0"), { params: { x: "-1" } })).toEqual({});
    expect(from(rule("a > 0"), { params: { x: "1" } })).toEqual({ a: 1 });
    expect(from(rule("a > 0 and a > b"), { params: { x: "-1" } })).toEqual({});
    const dates: Fields = [{ id: "start", type: "date", label: "S", min: "today()", prefill: { param: "s" } }, { id: "end", type: "date", label: "E", min: "if(start, start, today())", prefill: { locked: true } }];
    const sources = { params: { s: "2026-12-10" }, signed: { end: "2026-12-11" } };
    expect(from(dates, sources)).toEqual({ end: "2026-12-11" });
    // The same without the others, as when it's checked again on the server.
    expect(lockedAnswers(prepare(dates), sources.signed, { today })).toEqual({ end: "2026-12-11" });
  });

  it("doesn't take the signed part of a link for an answer", () => {
    const fields: Fields = [{ id: "a", type: "text", label: "A", prefill: { param: "p" } }];
    expect(from(fields, { params: { p: "Ada" } })).toEqual({ a: "Ada" });
    expect(from(fields, { params: { p: "x.y" }, signed: {} })).toEqual({});
    // Nor when its signature doesn't hold, as after the key's been replaced.
    const old = signAnswers("old key", { b: "C1" });
    for (const p of [old, [old, "Ada"]]) expect(from(fields, { params: { p }, signed: null })).toEqual({});
    expect(from(fields, { params: { p: "ada.lovelace" }, signed: null })).toEqual({ a: "ada.lovelace" });
  });

  it("leaves rules about other answers for later", () => {
    expect(from([{ id: "a", type: "number", label: "A", ...every, validations: [{ expr: "a > b", message: "No." }] }, { id: "b", type: "number", label: "B" }], { params: { x: "3" } })).toEqual({ a: 3 });
  });

  it("counts a signature before the link, and the link before the account", () => {
    const fields: Fields = [{ id: "mail", type: "email", label: "M", prefill: { param: "m", user: "email" } }, { id: "who", type: "text", label: "W", prefill: { user: "name" } }];
    const user = { email: "me@example.org", name: "Me" };
    expect(from(fields, { user })).toEqual({ mail: "me@example.org", who: "Me" });
    expect(from(fields, { user, params: { m: "link@example.org" } }).mail).toBe("link@example.org");
    expect(from(fields, { user, params: { m: "link@example.org" }, signed: { mail: "signed@example.org" } }).mail).toBe("signed@example.org");
    expect(from(fields, {})).toEqual({});
  });

  it("knows which parameters to take out of the address bar", () => {
    const f = prepare([{ id: "a", type: "text", label: "A", ...every }, { id: "h", type: "hidden", label: "H" }, { id: "no", type: "text", label: "N", prefill: { locked: true, param: "ignored" } }]);
    expect(prefillParams(f.definition)).toEqual(["p", "x", "h"]);
    expect(linkable(f.definition).map((q) => q.id)).toEqual(["a", "h", "no"]);
  });
});

describe("locked questions", () => {
  const fields: Fields = [
    { id: "ref", type: "text", label: "Case", required: true, pattern: "^C[0-9]+$", prefill: { locked: true, param: "ref", user: "name" } },
    { id: "secret", type: "hidden", label: "Batch", prefill: { locked: true } },
    { id: "name", type: "text", label: "Name", prefill: { param: "name" } },
  ];
  it("only listen to signed links", () => {
    expect(from(fields, { params: { ref: "C1", secret: "x", name: "Ada" }, user: { email: "e", name: "C2" } })).toEqual({ name: "Ada" });
    expect(from(fields, { signed: { ref: "C1", secret: 7, name: "Ada" } })).toEqual({ ref: "C1", secret: "7", name: "Ada" });
    expect(lockedAnswers(prepare(fields), { ref: "nonsense", name: "Ada" }, { today })).toEqual({});
  });
  it("lose whatever else was sent for them", () => {
    const form = prepare(fields);
    expect(withLocked(form, { ref: "C9", secret: "y", name: "Bo" }, { ref: "C1" })).toEqual({ ref: "C1", name: "Bo" });
    expect(withLocked(form, "nonsense", {})).toEqual({});
  });
  it("are always noted as prefilled, and others only while they're as they were", () => {
    const { definition } = prepare(fields);
    expect(prefilledFields(definition, { ref: "C1", name: "Ada" })).toEqual(["ref"]);
    expect(prefilledFields(definition, { ref: "C1", name: "Ada" }, ["name", "gone", 4])).toEqual(["ref", "name"]);
    expect(prefilledFields(definition, { name: "Ada" }, "name")).toEqual([]);
  });
  it("can't be ones a link can't fill in", () => {
    for (const bad of [
      { id: "s", type: "signature", label: "S", prefill: { locked: true } },
      { id: "c", type: "checkbox", label: "C", required: true, prefill: { locked: true } },
      { id: "g", type: "group", label: "G", fields: [{ id: "t", type: "text", label: "T", prefill: { locked: true } }] },
    ] as Fields)
      expect(validateFormDefinition(formInput([bad]))).toMatchObject({ ok: false, errors: [{ code: "cant_lock" }] });
  });
});

describe("signatures", () => {
  const key = "k".repeat(43);
  it("are what the documentation says, so other systems can make them", () => {
    const payload = Buffer.from('{"ref":"C1 é"}').toString("base64url");
    const token = `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
    expect(signAnswers(key, { ref: "C1 é" })).toBe(token);
    expect(readSigned(key, token)).toEqual({ ref: "C1 é" });
  });
  it("don't hold for anything else", () => {
    const token = signAnswers(key, { ref: "C1" });
    const [payload, sig] = token.split(".") as [string, string];
    const other = Buffer.from('{"ref":"C2"}').toString("base64url");
    for (const bad of [`${other}.${sig}`, `${payload}.${"A".repeat(43)}`, payload, `${payload}.`, `${token}x`, "", null, 4, [token], signAnswers("other", { ref: "C1" }), signAnswers(key, [] as never), signAnswers(key, { a: "x".repeat(9000) })])
      expect(readSigned(key, bad)).toBeNull();
    const notJson = Buffer.from("nope").toString("base64url");
    expect(readSigned(key, `${notJson}.${createHmac("sha256", key).update(notJson).digest("base64url")}`)).toBeNull();
  });
});

const h = (await testDb()) as TestDb;
describe.skipIf(!h)("prefilled links to a form", () => {
  afterAll(() => h.drop());
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const editor = auth.sessionFromCookie(auth.signIn("usr_dev_james"))!;
  const viewer = auth.sessionFromCookie(auth.signIn("usr_dev_lena"))!;
  let forms: ReturnType<typeof createFormService>;
  let svc: ReturnType<typeof createResponseService>;
  // Not while the tests are being listed, which happens without a database too.
  beforeAll(() => {
    forms = createFormService({ db: h.db, auth });
    svc = createResponseService({ db: h.db, billing: createMemoryBilling() });
  });
  const fields: Fields = [
    { id: "ref", type: "text", label: "Case", required: true, prefill: { locked: true } },
    { id: "name", type: "text", label: "Name", prefill: { param: "name" } },
    { id: "batch", type: "hidden", label: "Batch" },
  ];
  let n = 0;
  async function publish(f: Fields = fields, extra: Partial<FormDefinitionInput> = {}, id?: string): Promise<PublishedForm> {
    const row = id ? await forms.get(editor, id) : await forms.create(editor, { title: "T", slug: `prefill-${++n}` });
    await forms.saveDraft(editor, row.id, formInput(f, extra), row.draftUpdatedAt.toISOString());
    await forms.publish(editor, row.id, await forms.previewPublish(editor, row.id));
    return (await findPublishedForm(h.db, row.slug))!;
  }
  const signed = async (form: PublishedForm, answers: Record<string, unknown>) => signAnswers(await forms.prefillKey(editor, form.id), answers);
  const row = async (id: string) => (await h.db.select().from(tables.responses).where(eq(tables.responses.id, id)))[0]!;

  it("keep the signed answer whatever the browser sends", async () => {
    const form = await publish();
    const p = await signed(form, { ref: "C1", name: "Ada" });
    const out = await svc.submit(form, { answers: { ref: "C2", name: "Bo" }, signed: p, prefilled: [], today });
    if (!out.ok) throw new Error(out.reason);
    expect(await row(out.id)).toMatchObject({ data: { ref: "C1", name: "Bo" }, prefilledFields: ["ref"] });
    const same = await svc.submit(form, { answers: { name: "Ada" }, signed: p, prefilled: ["name"], today });
    if (!same.ok) throw new Error(same.reason);
    expect(await row(same.id)).toMatchObject({ data: { ref: "C1", name: "Ada" }, prefilledFields: ["ref", "name"] });
  });

  it("take nothing for a locked question without a signature that's right for this form", async () => {
    const form = await publish();
    const elsewhere = await signed(await publish(), { ref: "C1" });
    for (const p of [undefined, null, ""])
      expect(await svc.submit(form, { answers: { ref: "C2" }, signed: p, prefilled: ["ref"], today })).toMatchObject({ ok: false, errors: [{ fieldId: "ref", code: "required", message: expect.stringContaining("link you were sent") }] });
    for (const p of ["x.y", elsewhere, { toString: () => "x" } as never]) {
      expect(await svc.submit(form, { answers: { ref: "C2" }, signed: p, today })).toEqual({ ok: false, reason: "stale_link" });
      expect(await svc.saveProgress(form, { answers: { ref: "C2" }, signed: p, today })).toEqual({ ok: false, reason: "stale_link" });
    }
    const old = await signed(form, { ref: "C1" });
    const saved = await svc.saveProgress(form, { answers: {}, signed: old, today });
    if (!saved.ok) throw new Error(saved.reason);
    await forms.replacePrefillKey(editor, form.id);
    expect(await signedAnswers(h.db, form.id, old)).toBeNull();
    // What was saved before the key changed still counts.
    expect(await svc.submit(form, { answers: {}, signed: old, resumeToken: saved.token, today })).toMatchObject({ ok: true });
    expect(await signedAnswers(h.db, form.id, await signed(form, { ref: "C1" }))).toEqual({ ref: "C1" });
  });

  it("remember it through saving and resuming, where the link has gone", async () => {
    const form = await publish();
    const saved = await svc.saveProgress(form, { answers: { ref: "C2", name: "Ada" }, signed: await signed(form, { ref: "C1" }), prefilled: ["name"], today });
    if (!saved.ok) throw new Error(saved.reason);
    expect(await svc.resume(form, saved.token)).toMatchObject({ answers: { ref: "C1", name: "Ada" }, prefilled: ["ref", "name"] });
    await svc.saveProgress(form, { answers: { ref: "C3", name: "Ada" }, token: saved.token, today });
    const out = await svc.submit(form, { answers: { ref: "C4", name: "Ada" }, resumeToken: saved.token, today });
    if (!out.ok) throw new Error(out.reason);
    expect((await row(out.id)).data).toEqual({ ref: "C1", name: "Ada" });
  });

  it("don't trust what was typed before a question was locked", async () => {
    const open: Fields = [{ id: "ref", type: "text", label: "Case" }];
    const form = await publish(open);
    const saved = await svc.saveProgress(form, { answers: { ref: "typed" }, today });
    if (!saved.ok) throw new Error(saved.reason);
    const later = await publish(fields, {}, form.id);
    expect((await svc.resume(later, saved.token))!.answers).toEqual({});
    expect(await svc.submit(later, { answers: { ref: "typed" }, resumeToken: saved.token, today })).toMatchObject({ ok: false });
  });

  it("are made by editors, from answers the form accepts", async () => {
    const form = await publish([...fields, { id: "size", type: "number", label: "Size", prefill: { param: "size" } }]);
    const made = await forms.prefillLink(editor, form.id, { ref: "C1", name: "Ada & Bo", batch: "", other: "x" });
    if (!made.ok) throw new Error();
    const url = new URL(made.path, "https://x.example");
    expect([...url.searchParams.keys()]).toEqual(["name", "p"]);
    expect(url.searchParams.get("name")).toBe("Ada & Bo");
    expect(await signedAnswers(h.db, form.id, url.searchParams.get("p"))).toEqual({ ref: "C1" });
    expect(await forms.prefillLink(editor, form.id, { size: "big", name: "Ada" })).toEqual({ ok: false, refused: ["size"] });
    expect(await forms.prefillLink(editor, form.id, {})).toMatchObject({ ok: true, path: expect.stringMatching(/^\/f\/prefill-\d+$/) });
    await expect(forms.prefillLink(viewer, form.id, {})).rejects.toThrow();
    await expect(forms.prefillKey(viewer, form.id)).rejects.toThrow();
    await expect(forms.replacePrefillKey(viewer, form.id)).rejects.toThrow();
    const draft = await forms.create(editor, { title: "T", slug: "prefill-draft" });
    await expect(forms.prefillLink(editor, draft.id, {})).rejects.toThrow(/Publish the form first/);
  });

  it("give each question its own answer when their parameters clash, and go by the form's date", async () => {
    const form = await publish(
      [
        { id: "ref", type: "text", label: "Case", prefill: { locked: true } },
        { id: "one", type: "text", label: "1", prefill: { param: "x" } },
        { id: "two", type: "text", label: "2", prefill: { param: "x" } },
        { id: "pea", type: "text", label: "P", prefill: { param: "p" } },
        { id: "day", type: "date", label: "D", min: "today()", prefill: { param: "day" } },
      ],
      { settings: { timezone: "Pacific/Auckland" } },
    );
    const answers = { ref: "C1", one: "Ada", two: "Bob", pea: "Pea" };
    const made = await forms.prefillLink(editor, form.id, answers);
    if (!made.ok) throw new Error();
    const params = Object.fromEntries(new URL(made.path, "https://x.example").searchParams);
    expect(from(form.definition.pages[0]!.sections[0]!.fields, { params, signed: await signedAnswers(h.db, form.id, params.p) })).toEqual(answers);
    // Already the 13th in Auckland.
    const now = new Date("2026-12-12T12:00:00Z");
    expect(await forms.prefillLink(editor, form.id, { day: "2026-12-12" }, now)).toEqual({ ok: false, refused: ["day"] });
    expect(await forms.prefillLink(editor, form.id, { day: "2026-12-13" }, now)).toMatchObject({ ok: true });
    await expect(forms.prefillLink(editor, form.id, { ref: "x".repeat(6000) })).rejects.toThrow(/too long for a link/);
  });

  it("refuse a locked answer that breaks its own rule, when the link is made and when it's sent", async () => {
    const form = await publish([{ id: "a", type: "number", label: "A", required: true, prefill: { locked: true }, validations: [{ expr: "a > 0", message: "Positive only." }] }]);
    expect(await forms.prefillLink(editor, form.id, { a: "-1" })).toEqual({ ok: false, refused: ["a"] });
    expect(await forms.prefillLink(editor, form.id, { a: "1" })).toMatchObject({ ok: true });
    expect(await svc.submit(form, { answers: { a: -1 }, signed: await signed(form, { a: "-1" }), today })).toMatchObject({ ok: false, reason: "invalid", errors: [{ fieldId: "a", code: "required" }] });
    expect(await svc.submit(form, { answers: {}, signed: await signed(form, { a: "1" }), today })).toMatchObject({ ok: true });
  });
});
