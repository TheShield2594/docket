import { createDevAuth, devMembers, type Member, type Session } from "@platform/auth";
import { newId } from "@platform/core";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { CURRENT_SCHEMA_VERSION } from "../src/schema";
import { createFormService, findPublishedForm, FormError, preparePublished, slugify, starterDefinition, tables, type FormErrorCode } from "../src/server";
import { formInput, householdInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

const other: Member = { user: { id: "usr_other", name: "Other Org", email: "o@example.test" }, workspaceId: "wsp_other", role: "admin" };
const auth = createDevAuth({ secret: "s".repeat(32), members: [...devMembers, other], env: "test" });
const as = (userId: string): Session => auth.sessionFromCookie(auth.signIn(userId))!;
const admin = as("usr_dev_maria");
const editor = as("usr_dev_james");
const viewer = as("usr_dev_lena");
const outsider = as("usr_other");

async function code(p: Promise<unknown>): Promise<FormErrorCode | string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof FormError ? e.code : (e as Error).name;
  }
  return undefined;
}

describe("slugs and starters", () => {
  it("turns titles into links", () => {
    expect(slugify("Household benefits (2027)")).toBe("household-benefits-2027");
    expect(slugify("Café déjà vu!")).toBe("cafe-deja-vu");
    expect(slugify("Ab")).toBe("form-ab");
    expect(slugify("¿¿")).toBe("form");
    expect(slugify("x".repeat(80))).toHaveLength(48);
  });

  it("starts a form as one empty page", () => {
    const def = starterDefinition("Intake");
    expect(def).toMatchObject({ schemaVersion: CURRENT_SCHEMA_VERSION, title: "Intake", pages: [{ id: "page_1", sections: [{ id: "section_1", fields: [] }] }] });
  });
});

describe.skipIf(!h)("form service", () => {
  const svc = createFormService({ db: h?.db, auth });
  afterAll(() => h?.drop());

  it("won't publish a new question named like a phone number's standard form", async () => {
    const f = await svc.create(editor, { title: "Phones", slug: "phone-names" });
    await svc.saveDraft(editor, f.id, formInput([{ id: "tel", type: "phone", label: "T" }, { id: "tel_e164", type: "text", label: "Mine" }]), f.draftUpdatedAt.toISOString());
    const preview = await svc.previewPublish(editor, f.id);
    expect(preview).toMatchObject({ canPublish: false, errors: [{ code: "reserved_phone_key" }] });
    expect(await code(svc.publish(editor, f.id, preview))).toBe("cannot_publish");
    // One that was published before the name was reserved can go on.
    await h.db.insert(tables.formVersions).values({ formId: f.id, version: 1, definition: (await svc.get(editor, f.id)).draft, publishedBy: "usr_a" });
    await h.db.update(tables.forms).set({ publishedVersion: 1 }).where(eq(tables.forms.id, f.id));
    expect(await svc.publish(editor, f.id, await svc.previewPublish(editor, f.id))).toEqual({ version: 2 });
  });

  it("creates forms with a free link, scoped to the workspace", async () => {
    const a = await svc.create(editor, { title: "Household benefits" });
    const b = await svc.create(editor, { title: "Household benefits" });
    expect(a.slug).toBe("household-benefits");
    expect(b.slug).toMatch(/^household-benefits-[0-9a-z]{6}$/);
    expect(a.workspaceId).toBe("wsp_dev");
    expect(a.createdBy).toBe("usr_dev_james");
    expect(await code(svc.create(editor, { title: "X", slug: "household-benefits" }))).toBe("slug_taken");
    expect(await code(svc.create(editor, { title: "X", slug: "Bad Slug" }))).toBe("invalid_slug");
    expect(await code(svc.create(editor, { title: "   " }))).toBe("invalid_definition");
    expect((await svc.list(viewer)).map((f) => f.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await svc.list(outsider)).toEqual([]);
  });

  it("checks roles for every action", async () => {
    const f = await svc.create(admin, { title: "Roles" });
    expect(await code(svc.create(viewer, { title: "Nope" }))).toBe("AccessDenied");
    expect(await code(svc.list(null))).toBe("AccessDenied");
    expect(await code(svc.remove(editor, f.id))).toBe("AccessDenied");
    expect(await code(svc.get(outsider, f.id))).toBe("not_found");
    expect(await code(svc.setClosed(outsider, f.id, true))).toBe("not_found");
  });

  it("saves drafts, reports problems without refusing, and stops overwrites", async () => {
    const f = await svc.create(editor, { title: "Draft" });
    const broken = formInput([{ id: "age", type: "calculated", label: "Age", expr: "years_between(dob, today())" }], { title: "Draft" });
    const saved = await svc.saveDraft(editor, f.id, broken, f.draftUpdatedAt.toISOString());
    expect(saved.errors.map((e) => e.code)).toContain("unknown_field");
    expect(saved.draft.pages[0]!.sections[0]!.fields[0]!.id).toBe("age");

    // The first save moved the clock on, so the old timestamp is stale.
    expect(await code(svc.saveDraft(editor, f.id, broken, f.draftUpdatedAt.toISOString()))).toBe("stale");
    expect(await code(svc.saveDraft(editor, f.id, { title: "no pages" }, saved.draftUpdatedAt.toISOString()))).toBe("invalid_definition");
    expect(await code(svc.saveDraft(editor, newId("frm"), broken, saved.draftUpdatedAt.toISOString()))).toBe("not_found");

    const got = await svc.get(viewer, f.id);
    expect(got.errors.length).toBeGreaterThan(0);
  });

  it("publishes only what was reviewed, as immutable numbered versions", async () => {
    const f = await svc.create(editor, { title: "Household benefits application" });
    const draft = await svc.saveDraft(editor, f.id, householdInput(), f.draftUpdatedAt.toISOString());
    expect(draft.errors).toEqual([]);

    const preview = await svc.previewPublish(editor, f.id);
    expect(preview).toMatchObject({ canPublish: true, nextVersion: 1, basedOnVersion: null, diff: { firstPublish: true } });
    expect(await svc.publish(editor, f.id, preview)).toEqual({ version: 1 });
    expect(await code(svc.publish(editor, f.id, preview))).toBe("stale");

    let summary = (await svc.list(viewer)).find((x) => x.id === f.id)!;
    expect(summary).toMatchObject({ publishedVersion: 1, unpublishedChanges: false });

    // A compatible edit: relabel a field, remove an option.
    const next = householdInput() as ReturnType<typeof formInput>;
    const fields = next.pages[0]!.sections[0]!.fields;
    const state = fields.find((x) => x.id === "state") as { label: string; options: unknown[] };
    state.label = "State you live in";
    state.options = state.options.slice(0, 2);
    const v2draft = await svc.saveDraft(editor, f.id, next, draft.draftUpdatedAt.toISOString());
    summary = (await svc.list(viewer)).find((x) => x.id === f.id)!;
    expect(summary.unpublishedChanges).toBe(true);

    const p2 = await svc.previewPublish(editor, f.id);
    expect(p2.diff.changes.map((c) => c.kind)).toEqual(["option_removed", "label_changed"]);
    expect(p2.nextVersion).toBe(2);

    // Someone edits after the review: publishing what wasn't reviewed is refused.
    const v2b = await svc.saveDraft(editor, f.id, next, v2draft.draftUpdatedAt.toISOString());
    expect(await code(svc.publish(editor, f.id, p2))).toBe("stale");
    expect(await svc.publish(editor, f.id, await svc.previewPublish(editor, f.id))).toEqual({ version: 2 });

    // A blocked change: the same ID with a different type.
    const bad = structuredClone(next);
    const email = bad.pages[0]!.sections[0]!.fields.find((x) => x.id === "email")!;
    Object.assign(email, { type: "number" });
    delete (email as { autocomplete?: string }).autocomplete;
    await svc.saveDraft(editor, f.id, bad, v2b.draftUpdatedAt.toISOString());
    const p3 = await svc.previewPublish(editor, f.id);
    expect(p3.canPublish).toBe(false);
    expect(p3.diff.changes[0]).toMatchObject({ kind: "type_changed", severity: "blocked", id: "email" });
    expect(await code(svc.publish(editor, f.id, p3))).toBe("cannot_publish");

    const versions = await h.db.select().from(tables.formVersions);
    expect(versions.filter((v) => v.formId === f.id).map((v) => v.version)).toEqual([1, 2]);
    expect(await code(svc.publish(outsider, f.id, p3))).toBe("not_found");
  });

  it("won't publish a form with no questions", async () => {
    const f = await svc.create(editor, { title: "Empty" });
    const p = await svc.previewPublish(editor, f.id);
    expect(p.errors.map((e) => e.code)).toEqual(["no_questions"]);
    expect(p.canPublish).toBe(false);
    expect(await code(svc.publish(editor, f.id, p))).toBe("cannot_publish");
  });

  it("returns and exports definitions in a readable key order", async () => {
    const f = await svc.importJson(editor, JSON.stringify(householdInput()));
    expect(Object.keys((await svc.get(viewer, f.id)).draft).slice(0, 3)).toEqual(["schemaVersion", "title", "description"]);
    expect(Object.keys(JSON.parse((await svc.exportJson(viewer, f.id)).json))[0]).toBe("schemaVersion");
  });

  it("won't publish a draft with logic errors", async () => {
    const f = await svc.create(editor, { title: "Broken" });
    const saved = await svc.saveDraft(editor, f.id, formInput([{ id: "x", type: "calculated", label: "X", expr: "nope + 1" }]), f.draftUpdatedAt.toISOString());
    const p = await svc.previewPublish(editor, f.id);
    expect(p.canPublish).toBe(false);
    expect(await code(svc.publish(editor, f.id, { draftUpdatedAt: saved.draftUpdatedAt.toISOString(), basedOnVersion: null }))).toBe("cannot_publish");
  });

  it("imports and exports JSON", async () => {
    const imported = await svc.importJson(editor, JSON.stringify(householdInput()), "imported-form");
    expect(imported.slug).toBe("imported-form");
    expect(imported.errors).toEqual([]);
    const out = await svc.exportJson(viewer, imported.id);
    expect(out.filename).toBe("imported-form-draft.json");
    expect(JSON.parse(out.json).title).toBe("Household benefits application");

    const p = await svc.previewPublish(editor, imported.id);
    await svc.publish(editor, imported.id, p);
    expect((await svc.exportJson(viewer, imported.id, 1)).filename).toBe("imported-form-v1.json");
    expect(await code(svc.exportJson(viewer, imported.id, 9))).toBe("not_found");

    expect(await code(svc.importJson(editor, "{nope"))).toBe("invalid_json");
    const notAForm = await svc.importJson(editor, '{"title": 3}').catch((e: FormError) => e);
    expect(notAForm).toBeInstanceOf(FormError);
    expect((notAForm as FormError).issues.length).toBeGreaterThan(0);
  });

  it("closes, reopens and changes the link", async () => {
    const f = await svc.create(editor, { title: "Closing" });
    expect((await svc.setClosed(editor, f.id, true)).closed).toBe(true);
    expect((await svc.setClosed(editor, f.id, false)).closed).toBe(false);
    expect((await svc.changeSlug(editor, f.id, "new-link")).slug).toBe("new-link");
    expect(await code(svc.changeSlug(editor, f.id, "household-benefits"))).toBe("slug_taken");
    expect(await code(svc.changeSlug(editor, f.id, "x"))).toBe("invalid_slug");
  });

  it("finds published forms by their public link only", async () => {
    const f = await svc.create(editor, { title: "Public link" });
    expect(await findPublishedForm(h.db, f.slug)).toBe(null);
    await svc.saveDraft(editor, f.id, formInput([{ id: "name", type: "text", label: "Name" }], { title: "Public link" }), f.draftUpdatedAt.toISOString());
    await svc.publish(editor, f.id, await svc.previewPublish(editor, f.id));
    expect(await findPublishedForm(h.db, f.slug)).toMatchObject({ id: f.id, version: 1, closed: false, definition: { title: "Public link" } });
    expect(await findPublishedForm(h.db, "../etc")).toBe(null);
    const found = (await findPublishedForm(h.db, f.slug))!;
    const ready = preparePublished(found.id, found.version, found.definition);
    expect(ready.order).toEqual(["name"]);
    expect(preparePublished(found.id, found.version, found.definition)).toBe(ready);
  });

  it("refuses to delete a form that has responses", async () => {
    const f = await svc.create(editor, { title: "Keep" });
    await svc.saveDraft(editor, f.id, formInput([{ id: "name", type: "text", label: "Name" }]), f.draftUpdatedAt.toISOString());
    await svc.publish(editor, f.id, await svc.previewPublish(editor, f.id));
    await h.db.insert(tables.responses).values({
      id: newId("rsp"),
      workspaceId: "wsp_dev",
      formId: f.id,
      formVersion: 1,
      state: "submitted",
      status: "new",
      submittedAt: new Date(),
    });
    const err = await svc.remove(admin, f.id).catch((e: FormError) => e);
    expect(err).toMatchObject({ code: "has_responses", message: expect.stringContaining("1 response.") });

    const empty = await svc.create(editor, { title: "Gone" });
    await svc.remove(admin, empty.id);
    expect(await code(svc.get(viewer, empty.id))).toBe("not_found");
  });
});
