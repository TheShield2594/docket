import { describe, expect, it } from "vitest";
import { checkAnswers, evaluateForm, normaliseEmail, processSubmission, type LogicProblem, type PreparedForm } from "../src/engine";
import type { FormDefinitionInput } from "../src/schema";
import { validateFormDefinition } from "../src/validate";
import { formInput, householdInput } from "./helpers";

const TODAY = "2026-12-11";

function prepare(input: unknown): PreparedForm {
  const r = validateFormDefinition(input);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r;
}
const household = prepare(householdInput());
type FieldInput = FormDefinitionInput["pages"][number]["sections"][number]["fields"][number];
const single = (fields: FieldInput[], extra: Partial<FormDefinitionInput> = {}) => prepare(formInput(fields, extra));
const errorsOf = (form: PreparedForm, answers: unknown, pageIds?: string[]) =>
  processSubmission(form, answers, { today: TODAY, ...(pageIds ? { pageIds } : {}) }).errors.map((e) => `${e.code} @ ${e.key}`);

const pdf = (name = "pay.pdf", size = 1000, mimeType = "application/pdf") => ({ fileId: "fil_1", name, size, mimeType });

const ada = () => ({
  first_name: "Ada",
  last_name: "Okafor",
  email: "  ada@Example.COM ",
  date_of_birth: "1958-03-14",
  state: "IN",
  has_dependents: "yes",
  dependents: [
    { _rowId: "r1", dep_name: "Sam Okafor", dep_relationship: "child", dep_dob: "2014-09-02", dep_school: "Northview Middle" },
    { _rowId: "r2", dep_name: "Grace Okafor", dep_relationship: "parent", dep_dob: "1931-01-20", dep_school: "should be dropped" },
  ],
  monthly_income: 2400,
  income_proof: [pdf()],
  consent: true,
});

describe("evaluateForm on the household example", () => {
  it("works out calculated values on the server and ignores the client's", () => {
    const s = evaluateForm(household, { ...ada(), age: 12, household_size: 99 }, { today: TODAY });
    expect(s.fields.age!.value).toBe(68);
    expect(s.fields.household_size!.value).toBe(3);
    expect(s.fields.income_per_person!.value).toBe(800);
    expect(s.rows.dependents!.map((r) => r.fields.dep_age!.value)).toEqual([12, 95]);
    expect(s.data.age).toBe(68);
    expect(s.data.household_size).toBe(3);
  });

  it("shows conditional fields per row and only for the right rows", () => {
    const s = evaluateForm(household, ada(), { today: TODAY });
    const [sam, grace] = s.rows.dependents!;
    expect(sam!.rowId).toBe("r1");
    expect(sam!.fields.dep_school).toMatchObject({ visible: true, required: true });
    expect(grace!.fields.dep_school).toEqual({ visible: false, required: false, value: "should be dropped" });
    expect(s.fields.senior_note!.visible).toBe(true);
  });

  it("drops hidden answers, content fields and unknown keys from what's stored", () => {
    const s = evaluateForm(household, { ...ada(), senior_note: "x", not_a_field: 1 }, { today: TODAY });
    const rows = s.data.dependents as Record<string, unknown>[];
    expect(rows[0]).toEqual({ _rowId: "r1", dep_name: "Sam Okafor", dep_relationship: "child", dep_dob: "2014-09-02", dep_age: 12, dep_school: "Northview Middle" });
    expect(rows[1]).not.toHaveProperty("dep_school");
    expect(s.data).not.toHaveProperty("senior_note");
    expect(s.data).not.toHaveProperty("not_a_field");
    expect(s.data.email).toBe("ada@example.com");
  });

  it("hides a whole group, its rows and what reads it when the answer changes", () => {
    const s = evaluateForm(household, { ...ada(), has_dependents: "no" }, { today: TODAY });
    expect(s.fields.dependents!.visible).toBe(false);
    expect(s.rows.dependents!.every((r) => Object.values(r.fields).every((f) => !f.visible))).toBe(true);
    expect(s.fields.household_size!.value).toBe(1);
    expect(s.fields.income_per_person!.value).toBe(2400);
    expect(s.data).not.toHaveProperty("dependents");
  });

  it("treats wrongly typed answers as unanswered for logic", () => {
    const s = evaluateForm(household, { ...ada(), monthly_income: "2400" }, { today: TODAY });
    expect(s.fields.monthly_income!.value).toBe(null);
    expect(s.fields.income_per_person!.value).toBe(null);
    expect(s.fields.income_proof!.required).toBe(false);
  });

  it("works on empty or non-object answers", () => {
    for (const answers of [undefined, null, "x", [1]]) {
      const s = evaluateForm(household, answers, { today: TODAY });
      expect(s.fields.first_name).toEqual({ visible: true, required: true, value: null });
      expect(s.data).toEqual({ household_size: 1 });
    }
  });

  it("renders placeholders at top level and inside rows", () => {
    const s = evaluateForm(household, ada(), { today: TODAY });
    expect(s.render("Thanks, {{first_name}}")).toBe("Thanks, Ada");
    expect(s.render("Dependent {{$index + 1}}: {{dep_name}}", { group: "dependents", rowIndex: 1 })).toBe("Dependent 2: Grace Okafor");
    expect(s.render("{{dep_name}}", { group: "dependents", rowIndex: 9 })).toBe("");
  });

  it("reports logic problems with the field and expression they came from", () => {
    const form = single([
      { id: "a", type: "number", label: "A" },
      { id: "g", type: "group", label: "G", fields: [{ id: "c", type: "calculated", label: "C", expr: "10 / a" }] },
    ]);
    const problems: LogicProblem[] = [];
    evaluateForm(form, { a: 0, g: [{ _rowId: "x" }] }, { today: TODAY, report: (p) => problems.push(p) });
    expect(problems).toEqual([expect.objectContaining({ fieldId: "c", where: "expr", rowIndex: 0, message: expect.stringContaining("zero") })]);
  });

  it("applies page and section conditions", () => {
    const form = prepare(
      formInput([], {
        pages: [
          { id: "p1", sections: [{ id: "s1", fields: [{ id: "kind", type: "text", label: "Kind" }] }] },
          {
            id: "p2",
            visibleIf: 'kind == "business"',
            sections: [
              { id: "s2", fields: [{ id: "vat", type: "text", label: "VAT", required: true }] },
              { id: "s3", visibleIf: "vat != null", fields: [{ id: "note", type: "text", label: "Note" }] },
            ],
          },
          { id: "p3", sections: [{ id: "s4", visibleIf: "false", fields: [] as never }] },
        ],
      }),
    );
    const off = evaluateForm(form, { kind: "person", vat: "GB1" }, { today: TODAY });
    expect(off.pages).toEqual({ p1: { visible: true }, p2: { visible: false }, p3: { visible: true } });
    expect(off.fields.vat).toMatchObject({ visible: false, required: false });
    expect(off.data).toEqual({ kind: "person" });
    const on = evaluateForm(form, { kind: "business", vat: "GB1" }, { today: TODAY });
    expect(on.sections).toEqual({ s1: { visible: true }, s2: { visible: true }, s3: { visible: true }, s4: { visible: false } });
    expect(on.data).toEqual({ kind: "business", vat: "GB1" });
  });

  it("doesn't store blank answers", () => {
    const f = single([
      { id: "t", type: "text", label: "T" },
      { id: "m", type: "multi_choice", label: "M", options: [{ value: "a", label: "A" }] },
    ]);
    expect(evaluateForm(f, { t: "   ", m: [] }, { today: TODAY }).data).toEqual({});
  });

  it("keeps 'Other' text only when Other is chosen", () => {
    const form = single([{ id: "pet", type: "single_choice", label: "Pet", allowOther: true, options: [{ value: "cat", label: "Cat" }] }]);
    expect(evaluateForm(form, { pet: "_other", pet_other: "Newt" }, { today: TODAY }).data).toEqual({ pet: "_other", pet_other: "Newt" });
    expect(evaluateForm(form, { pet: "cat", pet_other: "Newt" }, { today: TODAY }).data).toEqual({ pet: "cat" });
  });

  it("stores only scalar calculated values", () => {
    const form = single([
      { id: "g", type: "group", label: "G", fields: [{ id: "n", type: "number", label: "N" }] },
      { id: "list", type: "calculated", label: "L", expr: "g.n" },
      { id: "flag", type: "calculated", label: "F", expr: "count(g) > 1" },
    ]);
    const s = evaluateForm(form, { g: [{ _rowId: "a", n: 1 }, { _rowId: "b", n: 2 }] }, { today: TODAY });
    expect(s.data).not.toHaveProperty("list");
    expect(s.data.flag).toBe(true);
  });
});

describe("checkAnswers on the household example", () => {
  it("accepts a complete, valid application", () => {
    const r = processSubmission(household, ada(), { today: TODAY });
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("lists every missing answer in document order, with keys for the error summary", () => {
    expect(errorsOf(household, { has_dependents: "yes", dependents: [{ _rowId: "r1", dep_relationship: "child" }], monthly_income: 10 })).toEqual([
      "required @ first_name",
      "required @ last_name",
      "required @ email",
      "required @ date_of_birth",
      "required @ state",
      "required @ dependents[0].dep_name",
      "required @ dependents[0].dep_dob",
      "required @ income_proof",
      "required @ consent",
    ]);
  });

  it("checks one page at a time for Continue", () => {
    const r = processSubmission(household, { has_dependents: "yes" }, { today: TODAY, pageIds: ["household"] });
    expect(r.errors.map((e) => [e.code, e.key, e.pageId, e.message])).toEqual([
      ["required", "dependents", "household", "Add at least 1 row."],
      ["required", "monthly_income", "household", "Answer this question."],
    ]);
  });

  it("requires the school only for school-age children, per row", () => {
    const answers = ada();
    delete (answers.dependents[0] as Record<string, unknown>).dep_school;
    const [e] = processSubmission(household, answers, { today: TODAY }).errors;
    expect(e).toEqual({ fieldId: "dep_school", pageId: "household", rowId: "r1", rowIndex: 0, key: "dependents[0].dep_school", code: "required", message: "Answer this question." });
  });

  it("never checks hidden fields", () => {
    expect(errorsOf(household, { ...ada(), has_dependents: "no", dependents: "garbage" })).toEqual([]);
  });

  it("checks date bounds written as expressions", () => {
    expect(errorsOf(household, { ...ada(), date_of_birth: "2027-01-01" })).toEqual(["date_too_late @ date_of_birth"]);
    const r = processSubmission(household, { ...ada(), date_of_birth: "2027-01-01" }, { today: TODAY });
    expect(r.errors[0]!.message).toBe("Enter a date on or before 11 December 2026.");
  });

  it("checks file type, size and count", () => {
    expect(errorsOf(household, { ...ada(), income_proof: [pdf("a.docx", 10, "application/msword")] })).toEqual(["file_type @ income_proof"]);
    expect(errorsOf(household, { ...ada(), income_proof: [pdf("big.pdf", 11 * 1024 * 1024)] })).toEqual(["file_too_big @ income_proof"]);
    expect(errorsOf(household, { ...ada(), income_proof: [pdf(), pdf(), pdf(), pdf()] })).toEqual(["too_many_files @ income_proof"]);
    expect(errorsOf(household, { ...ada(), income_proof: [{ fileId: "x" }] })).toEqual(["invalid_type @ income_proof"]);
  });

  it("checks group rows: limits, damaged rows and duplicate row IDs", () => {
    const row = (id: unknown) => ({ _rowId: id, dep_name: "A", dep_relationship: "partner", dep_dob: "1990-01-01" });
    expect(errorsOf(household, { ...ada(), dependents: Array.from({ length: 13 }, (_, i) => row(`r${i}`)) })).toEqual(["too_many_rows @ dependents"]);
    expect(errorsOf(household, { ...ada(), dependents: [row("a"), row("a"), row(5), "x"] })).toEqual(["invalid_row @ dependents[1]", "invalid_row @ dependents[2]", "invalid_row @ dependents[3]"]);
    expect(errorsOf(household, { ...ada(), dependents: { r: 1 } })).toEqual(["invalid_type @ dependents"]);
  });
});

describe("checkAnswers by field type", () => {
  const one = (field: FieldInput, value: unknown, extra: Record<string, unknown> = {}) => errorsOf(single([field]), { [field.id]: value, ...extra }).map((e) => e.split(" @ ")[0]);

  it("text: type, length, pattern", () => {
    const f: FieldInput = { id: "t", type: "text", label: "T", minLength: 2, maxLength: 4, pattern: "^[a-z]+$", patternMessage: "Lowercase only." };
    expect(one(f, 5)).toEqual(["invalid_type"]);
    expect(one(f, "a")).toEqual(["too_short"]);
    expect(one(f, "abcde")).toEqual(["too_long"]);
    expect(one(f, "AB")).toEqual(["pattern"]);
    expect(one(f, "abc")).toEqual([]);
    expect(one({ id: "t", type: "text", label: "T", pattern: "^[a-z]+$" }, "A1")).toEqual(["pattern"]);
    expect(one({ id: "t", type: "long_text", label: "T", maxLength: 1 }, "😀")).toEqual([]);
  });

  it("number: type, whole numbers, range, step", () => {
    const f: FieldInput = { id: "n", type: "number", label: "N", min: 1, max: 10, step: 0.5 };
    expect(one(f, "3")).toEqual(["invalid_type"]);
    expect(one(f, 0)).toEqual(["too_small"]);
    expect(one(f, 11)).toEqual(["too_big"]);
    expect(one(f, 1.25)).toEqual(["step"]);
    expect(one(f, 2.5)).toEqual([]);
    expect(one({ id: "n", type: "number", label: "N", integer: true }, 1.5)).toEqual(["not_integer"]);
    expect(one({ id: "n", type: "number", label: "N", step: 0.1 }, 0.3)).toEqual([]);
  });

  it("email and phone", () => {
    expect(one({ id: "e", type: "email", label: "E" }, "nope")).toEqual(["invalid_email"]);
    expect(one({ id: "e", type: "email", label: "E", maxLength: 5 }, "a@b.co.uk")).toEqual(["too_long"]);
    expect(one({ id: "e", type: "email", label: "E" }, 1)).toEqual(["invalid_type"]);
    expect(one({ id: "p", type: "phone", label: "P" }, "+1 (317) 555-0142")).toEqual([]);
    expect(one({ id: "p", type: "phone", label: "P" }, "call me")).toEqual(["invalid_phone"]);
    expect(one({ id: "p", type: "phone", label: "P" }, "1234")).toEqual(["invalid_phone"]);
    expect(one({ id: "p", type: "phone", label: "P" }, 3175550142)).toEqual(["invalid_type"]);
    expect(normaliseEmail(" Ada@Example.COM ")).toBe("Ada@example.com");
    expect(normaliseEmail("no-at")).toBe("no-at");
  });

  it("date: real dates and literal bounds", () => {
    const f: FieldInput = { id: "d", type: "date", label: "D", min: "2026-01-01", max: "2026-12-31" };
    expect(one(f, "2026-02-30")).toEqual(["invalid_date"]);
    expect(one(f, "2025-12-31")).toEqual(["date_too_early"]);
    expect(one(f, "2027-01-01")).toEqual(["date_too_late"]);
    expect(one(f, "2026-06-01")).toEqual([]);
    const ranged = single([
      { id: "from", type: "date", label: "From" },
      { id: "to", type: "date", label: "To", min: "from" },
    ]);
    expect(errorsOf(ranged, { to: "2000-01-01" })).toEqual([]);
    expect(errorsOf(ranged, { from: "2000-01-02", to: "2000-01-01" })).toEqual(["date_too_early @ to"]);
  });

  it("choices: known options, Other text, selection counts", () => {
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }];
    expect(one({ id: "s", type: "single_choice", label: "S", options }, "z")).toEqual(["unknown_option"]);
    expect(one({ id: "s", type: "dropdown", label: "S", options }, ["a"])).toEqual(["invalid_type"]);
    expect(one({ id: "s", type: "single_choice", label: "S", options }, "_other")).toEqual(["unknown_option"]);
    expect(one({ id: "s", type: "single_choice", label: "S", options, allowOther: true }, "_other", { s_other: " " })).toEqual(["other_text_required"]);
    expect(one({ id: "s", type: "single_choice", label: "S", options, allowOther: true }, "_other", { s_other: "Zed" })).toEqual([]);
    const m: FieldInput = { id: "m", type: "multi_choice", label: "M", options, minSelected: 2, maxSelected: 2, allowOther: true };
    expect(one(m, "a")).toEqual(["invalid_type"]);
    expect(one(m, ["a", "a"])).toEqual(["unknown_option"]);
    expect(one(m, ["a", "z"])).toEqual(["unknown_option"]);
    expect(one(m, ["a"])).toEqual(["too_few_selected"]);
    expect(one(m, ["a", "b", "c"])).toEqual(["too_many_selected"]);
    expect(one(m, ["a", "_other"])).toEqual(["other_text_required"]);
    expect(one(m, ["a", "b"])).toEqual([]);
  });

  it("checkbox: a required box must be ticked", () => {
    expect(one({ id: "c", type: "checkbox", label: "C", required: true }, false)).toEqual(["required"]);
    expect(one({ id: "c", type: "checkbox", label: "C" }, false)).toEqual([]);
    expect(one({ id: "c", type: "checkbox", label: "C" }, "yes")).toEqual(["invalid_type"]);
  });

  it("files default to one file and accept wildcards and extensions", () => {
    expect(one({ id: "f", type: "file", label: "F" }, [pdf(), pdf()])).toEqual(["too_many_files"]);
    expect(one({ id: "f", type: "file", label: "F", accept: ["image/*"] }, [pdf("x.png", 1, "image/png")])).toEqual([]);
    expect(one({ id: "f", type: "file", label: "F", accept: [".PDF"] }, [pdf("X.pdf", 1, "application/octet-stream")])).toEqual([]);
    expect(one({ id: "f", type: "file", label: "F", maxFiles: 2 }, [pdf(), pdf(), pdf()])).toEqual(["too_many_files"]);
  });

  it("gives each type a plain required message", () => {
    const msgs = (field: FieldInput) => processSubmission(single([{ ...field, required: true } as FieldInput]), {}, { today: TODAY }).errors.map((e) => e.message);
    expect(msgs({ id: "a", type: "dropdown", label: "A", options: [{ value: "x", label: "X" }] })).toEqual(["Choose an option."]);
    expect(msgs({ id: "a", type: "multi_choice", label: "A", options: [{ value: "x", label: "X" }] })).toEqual(["Choose at least one option."]);
    expect(msgs({ id: "a", type: "checkbox", label: "A" })).toEqual(["Tick this box to continue."]);
    expect(msgs({ id: "a", type: "file", label: "A" })).toEqual(["Upload a file."]);
    expect(msgs({ id: "a", type: "date", label: "A" })).toEqual(["Enter a date."]);
    expect(msgs({ id: "a", type: "text", label: "A" })).toEqual(["Answer this question."]);
  });

  it("treats blank text and empty lists as unanswered", () => {
    expect(one({ id: "t", type: "text", label: "T", required: true }, "   ")).toEqual(["required"]);
    expect(one({ id: "m", type: "multi_choice", label: "M", required: true, options: [{ value: "a", label: "A" }] }, [])).toEqual(["required"]);
  });

  it("runs requiredIf and cross-field rules; a rule that comes out null doesn't fail", () => {
    const form = single([
      { id: "start", type: "date", label: "Start" },
      { id: "end", type: "date", label: "End", requiredIf: "start != null", validations: [{ expr: "start == null or end >= start", message: "End must be on or after the start." }] },
      { id: "n", type: "number", label: "N", validations: [{ expr: "start", message: "Never shown." }] },
    ]);
    const errs = (a: unknown) => processSubmission(form, a, { today: TODAY }).errors.map((e) => `${e.code}: ${e.message}`);
    expect(errs({ start: "2026-05-02" })).toEqual(["required: Enter a date."]);
    expect(errs({ start: "2026-05-02", end: "2026-05-01" })).toEqual(["rule: End must be on or after the start."]);
    expect(errs({ end: "2026-05-01" })).toEqual([]);
    expect(errs({})).toEqual([]);
    expect(errs({ n: 3 })).toEqual([]);
  });

  it("runs rules on groups and minimum row counts", () => {
    const form = single([
      {
        id: "g",
        type: "group",
        label: "G",
        minRows: 2,
        validations: [{ expr: "sum(g.n) <= 10", message: "The total can't be over 10." }],
        fields: [{ id: "n", type: "number", label: "N" }],
      },
    ]);
    expect(errorsOf(form, { g: [{ _rowId: "a", n: 1 }] })).toEqual(["too_few_rows @ g"]);
    expect(processSubmission(form, { g: [{ _rowId: "a", n: 1 }] }, { today: TODAY }).errors[0]!.message).toBe("Add at least 2 rows. There is 1 so far.");
    expect(errorsOf(form, { g: [{ _rowId: "a", n: 6 }, { _rowId: "b", n: 6 }] })).toEqual(["rule @ g"]);
    expect(errorsOf(form, { g: [{ _rowId: "a", n: 6 }, { _rowId: "b", n: 4 }] })).toEqual([]);
  });

  it("can be called with a state from evaluateForm directly", () => {
    const state = evaluateForm(household, ada(), { today: TODAY });
    expect(checkAnswers(household, state, ada())).toEqual([]);
  });
});
