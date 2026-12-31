import { createDevAuth, devMembers } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import type { Section } from "../src/schema";
import { sectionSchema } from "../src/schema/form";
import { createBlocks, createFormService } from "../src/server";
import { insertSection, missingFrom } from "../src/ui/builder/blocks";
import { record, redo, startHistory, undo } from "../src/ui/builder/history";
import { validateFormDefinition } from "../src/validate";
import { form, formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const contact = sectionSchema.parse({
  id: "s1",
  title: "Contact {{ name }}",
  fields: [
    { id: "name", type: "text", label: "Name" },
    { id: "age", type: "number", label: "Age of {{ name }}, {{name}} again" },
    { id: "age_2", type: "number", label: "Another", visibleIf: 'age > 17 and name != "name" and round(age) > 0' },
    { id: "born", type: "date", label: "Born", min: "add_months(today(), 0 - age)", max: "2030-01-01", validations: [{ expr: "age_2 != age", message: "No" }] },
    { id: "kids", type: "group", label: "Children", rowLabel: "{{ kid_age }} of {{ name }}", fields: [{ id: "kid_age", type: "number", label: "Age" }, { id: "older", type: "text", label: "x", visibleIf: "kid_age > age" }] },
    { id: "total", type: "calculated", label: "Total", expr: "sum(kids.kid_age) + age" },
  ],
}) as Section;

describe("inserting a section", () => {
  const target = form([
    { id: "name", type: "text", label: "Name" },
    { id: "age", type: "number", label: "Age" },
    { id: "kid_age", type: "number", label: "Other", visibleIf: 'name == "x"' },
  ]);
  const at = { pageId: target.pages[0]!.id };

  it("gives clashing questions new IDs, and its logic follows", () => {
    const before = structuredClone(target);
    const out = insertSection(target, contact, at);
    expect(target).toEqual(before);
    // age_2 is the block's own, so age can't be that.
    expect(out.renamed).toEqual([{ from: "name", to: "name_2" }, { from: "age", to: "age_3" }, { from: "kid_age", to: "kid_age_2" }]);
    const s = out.def.pages[0]!.sections.at(-1)!;
    expect(s.id).toBe(out.id);
    expect(s.title).toBe("Contact {{ name_2 }}");
    const f = Object.fromEntries(s.fields.map((x) => [x.id, x])) as Record<string, Record<string, unknown>>;
    expect(f.age_3!.label).toBe("Age of {{ name_2 }}, {{name_2}} again");
    expect(f.age_2!.visibleIf).toBe('age_3 > 17 and name_2 != "name" and round(age_3) > 0');
    expect(f.born).toMatchObject({ min: "add_months(today(), 0 - age_3)", max: "2030-01-01", validations: [{ expr: "age_2 != age_3" }] });
    expect(f.kids).toMatchObject({ rowLabel: "{{ kid_age_2 }} of {{ name_2 }}", fields: [{ id: "kid_age_2" }, { visibleIf: "kid_age_2 > age_3" }] });
    expect(f.total!.expr).toBe("sum(kids.kid_age_2) + age_3");
    // The form's own is as it was.
    expect(out.def.pages[0]!.sections[0]).toEqual(target.pages[0]!.sections[0]);
    const again = insertSection(out.def, contact, { ...at, afterId: target.pages[0]!.sections[0]!.id });
    expect(again.def.pages[0]!.sections.map((x) => x.id)).toEqual([target.pages[0]!.sections[0]!.id, again.id, out.id]);
    const checked = validateFormDefinition(again.def);
    expect(checked.ok ? [] : checked.errors.filter((e) => e.code !== "unknown_function")).toEqual([]);
  });

  it("is one step to undo", () => {
    const h = record(startHistory(target), insertSection(target, contact, at).def, null);
    expect(undo(h).present).toEqual(target);
    expect(redo(undo(h)).present).toEqual(h.present);
  });

  it("leaves logic it can't read, and says what a section needs from elsewhere", () => {
    const s = sectionSchema.parse({ id: "s", visibleIf: "consent and count(kids) > $index", fields: [{ id: "name", type: "text", label: "N", visibleIf: "name =" }] }) as Section;
    expect(insertSection(target, s, at).def.pages[0]!.sections.at(-1)!.fields[0]).toMatchObject({ id: "name_2", visibleIf: "name =" });
    expect(missingFrom(s)).toEqual(["consent", "kids"]);
    expect(missingFrom(contact)).toEqual([]);
    expect(() => insertSection(target, s, { pageId: "nope" })).toThrow();
  });
});

const h = (await testDb()) as TestDb;
describe.skipIf(!h)("kept blocks", () => {
  afterAll(() => h.drop());
  const outsider = { user: { id: "usr_other", name: "Other", email: "o@example.test" }, workspaceId: "wsp_other", role: "admin" as const };
  const auth = createDevAuth({ secret: "s".repeat(32), members: [...devMembers, outsider], env: "test" });
  const [editor, viewer, other] = ["usr_dev_james", "usr_dev_lena", "usr_other"].map((id) => auth.sessionFromCookie(auth.signIn(id))!);
  const blocks = createBlocks({ db: h.db, auth });
  const one = (over: object = {}) => ({ name: "Contact", description: "", section: contact, ...over });

  it("are for editors to change and viewers to see, in their workspace", async () => {
    const b = await blocks.create(editor!, one({ name: " Contact " }));
    expect(b.name).toBe("Contact");
    expect((await blocks.list(viewer!)).map((x) => x.id)).toEqual([b.id]);
    expect(await blocks.list(other!)).toEqual([]);
    for (const go of [() => blocks.create(viewer!, one()), () => blocks.rename(viewer!, b.id, { name: "X" }), () => blocks.remove(viewer!, b.id), () => blocks.saveSection(viewer!, b.id, contact, b.updatedAt.toISOString())]) await expect(go()).rejects.toThrow();
    await expect(blocks.get(other!, b.id)).rejects.toMatchObject({ code: "not_found" });
    await blocks.remove(other!, b.id);
    await blocks.rename(editor!, b.id, { name: "People", description: "Who" });
    expect(await blocks.get(viewer!, b.id)).toMatchObject({ name: "People", description: "Who" });
    await expect(blocks.rename(other!, b.id, { name: "X" })).rejects.toMatchObject({ code: "not_found" });
    await expect(blocks.create(editor!, one({ name: " " }))).rejects.toThrow("Give the block a name.");
    await expect(blocks.create(editor!, one({ section: { id: "s", fields: [] } }))).rejects.toThrow("at least one question");
    await expect(blocks.create(editor!, one({ section: { id: "s", fields: [{ id: "x" }] } }))).rejects.toThrow("isn't finished");
    await blocks.remove(editor!, b.id);
    await expect(blocks.saveSection(editor!, b.id, contact, b.updatedAt.toISOString())).rejects.toMatchObject({ code: "not_found" });
  });

  it("don't change forms they're in, or overwrite someone else's change", async () => {
    const b = await blocks.create(editor!, one());
    const forms = createFormService({ db: h.db, auth });
    const f = await forms.create(editor!, { title: "T", slug: "with-block" });
    const { def } = insertSection(f.draft, b.section, { pageId: f.draft.pages[0]!.id });
    const saved = await forms.saveDraft(editor!, f.id, def, f.draftUpdatedAt.toISOString());
    const changed = await blocks.saveSection(editor!, b.id, { ...contact, title: "New" }, b.updatedAt.toISOString());
    expect(changed.section.title).toBe("New");
    expect((await forms.get(editor!, f.id)).draft).toEqual(saved.draft);
    await expect(blocks.saveSection(editor!, b.id, contact, new Date(0).toISOString())).rejects.toMatchObject({ code: "stale" });
  });

  it("go in a form's file and come back once", async () => {
    const all = await blocks.exportAll(viewer!);
    const json = JSON.stringify({ ...formInput([]), blocks: all });
    expect((await createFormService({ db: h.db, auth }).importJson(other!, json)).draft).not.toHaveProperty("blocks");
    expect(await blocks.importAll(other!, JSON.parse(json).blocks)).toBe(all.length);
    expect(await blocks.importAll(other!, JSON.parse(json).blocks)).toBe(0);
    expect(await blocks.exportAll(other!)).toEqual(all);
    await expect(blocks.importAll(other!, [{ name: "x" }])).rejects.toMatchObject({ code: "invalid_definition" });
  });
});
