import { describe, expect, it } from "vitest";
import { formDefinitionSchema } from "../src/schema";
import { canRedo, canUndo, HISTORY_LIMIT, record, redo, startHistory, undo } from "../src/ui/builder/history";
import * as ops from "../src/ui/builder/ops";
import { validateFormDefinition } from "../src/validate";
import { form, householdInput } from "./helpers";

const base = () =>
  form(
    [
      { id: "name", type: "text", label: "Name" },
      { id: "kids", type: "group", label: "Kids", fields: [{ id: "kid", type: "text", label: "Kid" }] },
      { id: "age", type: "number", label: "Age" },
    ],
    { pages: [{ id: "p1", sections: [{ id: "s1", fields: [] }] }] },
  );
const two = () => {
  const d = base();
  d.pages[0]!.sections[0]!.fields = [
    { id: "name", type: "text", label: "Name" },
    { id: "kids", type: "group", label: "Kids", fields: [{ id: "kid", type: "text", label: "Kid" }] },
    { id: "age", type: "number", label: "Age" },
  ];
  d.pages[0]!.sections.push({ id: "s2", fields: [{ id: "email", type: "email", label: "Email" }] });
  d.pages.push({ id: "p2", sections: [{ id: "s3", fields: [] }] });
  return d;
};
const ids = (d: ops.Def, section = 0, page = 0) => d.pages[page]!.sections[section]!.fields.map((f) => f.id);
const valid = (d: ops.Def) => expect(validateFormDefinition(d)).toMatchObject({ ok: true });

describe("builder ops", () => {
  it("make unique, valid IDs", () => {
    const d = two();
    expect(ops.uniqueId(d, "name")).toBe("name_2");
    expect(ops.uniqueId(d, "Home Address!")).toBe("home_address");
    expect(ops.uniqueId(d, "123")).toBe("field");
    expect(ops.allIds(d)).toEqual(new Set(["p1", "s1", "name", "kids", "kid", "age", "s2", "email", "p2", "s3"]));
  });

  it("find fields, including inside groups", () => {
    const d = two();
    expect(ops.locateField(d, "kid")).toEqual({ pageIndex: 0, sectionIndex: 0, groupIndex: 1, index: 0 });
    expect(ops.findField(d, "email")?.label).toBe("Email");
    expect(ops.findField(d, "nope")).toBeNull();
  });

  it("add every type of field with valid starting values, without changing the input", () => {
    let d = two();
    const before = structuredClone(d);
    for (const type of ["text", "long_text", "number", "email", "phone", "date", "single_choice", "multi_choice", "dropdown", "checkbox", "file", "calculated", "content", "group"] as const) {
      d = ops.addField(d, "s3", type).def;
    }
    expect(two()).toEqual(before);
    valid(d);
    expect(ids(d, 0, 1)).toEqual(["question", "question_2", "question_3", "question_4", "question_5", "question_6", "question_7", "question_8", "question_9", "question_10", "question_11", "question_12", "note", "group"]);
    expect(ops.findField(d, "group")).toMatchObject({ fields: [{ id: "group_item" }] });

    const inGroup = ops.addField(two(), "s1", "date", { groupId: "kids", index: 0 });
    expect(ops.findField(inGroup.def, "kids")).toMatchObject({ fields: [{ id: inGroup.id, type: "date" }, { id: "kid" }] });
    expect(() => ops.addField(two(), "s1", "group", { groupId: "kids" })).toThrow(ops.BuilderError);
    expect(() => ops.addField(two(), "s1", "text", { groupId: "name" })).toThrow(/isn't a repeating group/);
    expect(() => ops.addField(two(), "nope", "text")).toThrow(/no section/);
  });

  it("update, rename and retype fields", () => {
    let d = ops.updateField(two(), "name", { required: true, description: "Full name", placeholder: "" });
    expect(ops.findField(d, "name")).toEqual({ id: "name", type: "text", label: "Name", required: true, description: "Full name" });
    d = ops.updateField(d, "name", { description: undefined });
    expect(ops.findField(d, "name")).not.toHaveProperty("description");
    expect(() => ops.updateField(d, "name", { id: "x" })).toThrow(/renameField/);
    expect(() => ops.updateField(d, "ghost", {})).toThrow(/no question/);

    expect(ops.renameField(d, "name", "name")).toBe(d);
    expect(ops.findField(ops.renameField(d, "kid", "child"), "child")).toBeTruthy();
    expect(() => ops.renameField(d, "name", "Bad ID")).toThrow(/lowercase/);
    expect(() => ops.renameField(d, "name", "age")).toThrow(/already used/);

    d = ops.updateField(d, "name", { visibleIf: "age > 1", requiredIf: "age > 2" });
    const choice = ops.changeFieldType(d, "name", "single_choice");
    expect(ops.findField(choice, "name")).toMatchObject({ type: "single_choice", label: "Name", required: true, visibleIf: "age > 1", options: [{ value: "option_1" }, { value: "option_2" }] });
    const dropdown = ops.changeFieldType(ops.updateField(choice, "name", { options: [{ value: "a", label: "A" }] }), "name", "dropdown");
    expect(ops.findField(dropdown, "name")).toMatchObject({ options: [{ value: "a", label: "A" }] });
    const content = ops.changeFieldType(d, "name", "content");
    expect(ops.findField(content, "name")).toEqual({ id: "name", type: "content", label: "Name", body: "Add some guidance here.", visibleIf: "age > 1" });
    expect(ops.findField(ops.changeFieldType(d, "name", "calculated"), "name")).toEqual({ id: "name", type: "calculated", label: "Name", expr: "0", visibleIf: "age > 1" } as never);
    expect(ops.changeFieldType(d, "name", "text")).toBe(d);
    expect(() => ops.changeFieldType(d, "kid", "group")).toThrow(/can't contain/);
    expect(() => ops.changeFieldType(d, "kids", "text")).toThrow(/can't be changed/);
    valid(ops.changeFieldType(two(), "age", "group"));
  });

  it("remove and duplicate fields", () => {
    const d = two();
    expect(ids(ops.removeField(d, "age"))).toEqual(["name", "kids"]);
    expect(() => ops.removeField(d, "kid")).toThrow(/at least one question/);
    const dup = ops.duplicateField(d, "kids");
    expect(dup.id).toBe("kids_copy");
    expect(ids(dup.def)).toEqual(["name", "kids", "kids_copy", "age"]);
    expect(ops.findField(dup.def, "kids_copy")).toMatchObject({ fields: [{ id: "kid_copy" }] });
    valid(dup.def);
    expect(ops.duplicateField(dup.def, "kids").id).toBe("kids_copy_2");
  });

  it("move fields up and down, across sections, and by drag", () => {
    const d = two();
    expect(ids(ops.moveField(d, "age", -1))).toEqual(["name", "age", "kids"]);
    const down = ops.moveField(d, "age", 1);
    expect(ids(down)).toEqual(["name", "kids"]);
    expect(ids(down, 1)).toEqual(["age", "email"]);
    const up = ops.moveField(d, "email", -1);
    expect(ids(up)).toEqual(["name", "kids", "age", "email"]);
    expect(ops.moveField(d, "name", -1)).toBe(d);
    const toNextPage = ops.moveField(d, "email", 1);
    expect(ids(toNextPage, 0, 1)).toEqual(["email"]);
    expect(ops.moveField(toNextPage, "email", 1)).toBe(toNextPage);
    expect(ops.moveField(d, "kid", 1)).toBe(d);

    const dragged = ops.moveFieldTo(d, "name", "s2", 1);
    expect(ids(dragged)).toEqual(["kids", "age"]);
    expect(ids(dragged, 1)).toEqual(["email", "name"]);
    expect(ids(ops.moveFieldTo(d, "name", "s1", 99))).toEqual(["kids", "age", "name"]);
    expect(ids(ops.moveFieldTo(d, "name", "s1", 2))).toEqual(["kids", "name", "age"]);
    expect(ids(ops.moveFieldTo(d, "age", "s1", 0))).toEqual(["age", "name", "kids"]);
    expect(() => ops.moveFieldTo(d, "kid", "s2", 0)).toThrow(/stay in that group/);
  });

  it("add, change, move and remove pages and sections", () => {
    let d = two();
    const page = ops.addPage(d, "p1");
    expect(page.def.pages.map((p) => p.id)).toEqual(["p1", "page_3", "p2"]);
    expect(page.def.pages[1]).toEqual({ id: "page_3", title: "Page 3", sections: [{ id: "section_page_3", fields: [] }] });
    expect(ops.addPage(d).def.pages.at(-1)!.id).toBe("page_3");
    expect(() => ops.addPage(d, "nope")).toThrow(/no page/);

    d = ops.updatePage(d, "p2", { title: "More", visibleIf: "age > 1" });
    expect(d.pages[1]).toMatchObject({ title: "More", visibleIf: "age > 1" });
    expect(ops.updatePage(d, "p2", { title: "" }).pages[1]).not.toHaveProperty("title");
    expect(() => ops.updatePage(d, "p2", { id: "x" })).toThrow(/can't be changed/);
    expect(ops.movePage(d, "p2", -1).pages.map((p) => p.id)).toEqual(["p2", "p1"]);
    expect(ops.movePage(d, "p2", 1)).toBe(d);
    expect(ops.removePage(d, "p2").pages).toHaveLength(1);
    expect(() => ops.removePage(ops.removePage(d, "p2"), "p1")).toThrow(/at least one page/);

    const sec = ops.addSection(d, "p2");
    expect(sec.def.pages[1]!.sections.map((s) => s.id)).toEqual(["s3", "section_2"]);
    d = ops.updateSection(sec.def, sec.id, { title: "Extra", description: "More detail" });
    expect(d.pages[1]!.sections[1]).toMatchObject({ title: "Extra", description: "More detail" });
    expect(ops.moveSection(d, "s2", -1).pages[0]!.sections.map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(ops.moveSection(d, "s2", 1)).toBe(d);
    expect(ops.removeSection(d, "s2").pages[0]!.sections.map((s) => s.id)).toEqual(["s1"]);
    expect(() => ops.removeSection(d, "s3_missing")).toThrow(/no section/);
    expect(() => ops.removeSection(ops.removeSection(d, "s2"), "s1")).toThrow(/at least one section/);
    valid(d);
  });

  it("change the title, settings and theme", () => {
    let d = ops.updateForm(two(), { title: "New", description: "About" });
    expect(d).toMatchObject({ title: "New", description: "About" });
    d = ops.updateForm(d, { description: "" });
    expect(d).not.toHaveProperty("description");
    expect(ops.updateForm(d, {}).title).toBe("New");
    d = ops.updateSettings(d, "receipt", { enabled: true });
    expect(d.settings.receipt).toEqual({ enabled: true, includeAnswers: true, email: null });
    d = ops.setTimezone(d, "Europe/London");
    expect(d.settings.timezone).toBe("Europe/London");
    expect(ops.setTimezone(d, undefined).settings).not.toHaveProperty("timezone");
    d = ops.updateTheme(d, { colors: { primary: "#112233" }, radius: "lg" });
    expect(d.theme).toMatchObject({ radius: "lg", colors: { primary: "#112233", text: "#1B1F1D" } });
    expect(formDefinitionSchema.safeParse(d).success).toBe(true);
  });

  it("keep the example form valid through a round of edits", () => {
    const parsed = formDefinitionSchema.parse(householdInput());
    let d = ops.duplicateField(parsed, "first_name").def;
    d = ops.moveField(d, "first_name_copy", 1);
    d = ops.addField(d, parsed.pages[0]!.sections[0]!.id, "multi_choice").def;
    valid(d);
  });
});

describe("builder history", () => {
  it("undoes and redoes, coalescing typing in one property", () => {
    let h = startHistory("a");
    expect(canUndo(h)).toBe(false);
    h = record(h, "ab", "label", 1000);
    h = record(h, "abc", "label", 1500);
    expect(h.past).toEqual(["a"]);
    h = record(h, "abcd", "label", 3000);
    expect(h.past).toEqual(["a", "abc"]);
    h = record(h, "x", null, 3100);
    expect(record(h, h.present)).toBe(h);
    h = undo(h);
    expect(h.present).toBe("abcd");
    expect(canRedo(h)).toBe(true);
    h = undo(undo(h));
    expect(h.present).toBe("a");
    expect(undo(h)).toBe(h);
    h = redo(h);
    expect(h.present).toBe("abc");
    h = record(h, "new");
    expect(canRedo(h)).toBe(false);
    expect(redo(h)).toBe(h);
  });

  it("keeps a limited number of steps", () => {
    let h = startHistory(0);
    for (let i = 1; i <= HISTORY_LIMIT + 10; i++) h = record(h, i);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]).toBe(10);
  });
});
