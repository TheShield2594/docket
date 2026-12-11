import { describe, expect, it } from "vitest";
import { analyzeForm, checkExpression, expressionSites, topologicalOrder, type Scope } from "../src/logic";
import { indexForm, type FormDefinition, type GroupField } from "../src/schema";
import { form } from "./helpers";

const text = (id: string, extra: object = {}) => ({ id, type: "text" as const, label: id, ...extra });
const calc = (id: string, expr: string) => ({ id, type: "calculated" as const, label: id, expr });

const base = form([
  text("first_name"),
  { id: "age", type: "number", label: "Age" },
  { id: "state", type: "dropdown", label: "State", options: [{ value: "IN", label: "Indiana" }, { value: "OH", label: "Ohio" }] },
  { id: "colour", type: "single_choice", label: "Colour", options: [{ value: "red", label: "Red" }], allowOther: true },
  { id: "note", type: "content", body: "Note" },
  {
    id: "deps",
    type: "group",
    label: "Dependents",
    fields: [text("dep_name"), { id: "dep_age", type: "number", label: "Age" }, { id: "dep_note", type: "content", body: "x" }],
  },
]);
const index = indexForm(base);
const top: Scope = { group: null };
const inGroup: Scope = { group: index.fields.get("deps")!.field as GroupField };

const problems = (src: string, scope = top) => checkExpression(src, scope, index).issues.map((i) => i.message);
const deps = (src: string, scope = top) => [...checkExpression(src, scope, index).dependencies].sort();

describe("checkExpression", () => {
  it("accepts valid expressions and lists their dependencies", () => {
    expect(problems('age >= 65 and state == "IN"')).toEqual([]);
    expect(deps('age >= 65 and state == "IN"')).toEqual(["age", "state"]);
  });

  it("reports syntax errors with their position", () => {
    const [issue] = checkExpression("age >= ", top, index).issues;
    expect(issue).toMatchObject({ code: "expression_syntax", span: { start: 7, end: 7 } });
  });

  it("reports unknown fields and functions, and wrong arity", () => {
    expect(problems("agee > 3")).toEqual(['There\'s no field with the ID "agee".']);
    expect(problems("sqrt(age)")).toEqual(['Unknown function "sqrt".']);
    expect(problems("round()")).toEqual(["round() takes 1 to 2 arguments."]);
    expect(problems("if(age, 1)")).toEqual(["if() takes exactly 3 arguments."]);
  });

  it("checks references inside every kind of node", () => {
    expect(problems("not x")).toHaveLength(1);
    expect(problems("-x")).toHaveLength(1);
    expect(problems("[x, y]")).toHaveLength(2);
    expect(problems("x or y")).toHaveLength(2);
    expect(problems("round(x)")).toHaveLength(1);
  });

  it("rejects references to text blocks", () => {
    expect(problems("note")).toEqual(['"note" is a text block and has no value.']);
    expect(problems("deps.dep_note")).toEqual(['"dep_note" is a text block and has no value.']);
  });

  it("handles repeating-group scope from outside", () => {
    expect(problems("count(deps) > 1")).toEqual([]);
    expect(deps("count(deps)")).toEqual(["deps"]);
    expect(problems("sum(deps.dep_age)")).toEqual([]);
    expect(deps("sum(deps.dep_age)")).toEqual(["dep_age"]);
    expect(problems("dep_age > 3")[0]).toBe('"dep_age" is inside the repeating group "deps". Outside it, use deps.dep_age (a list), e.g. sum(deps.dep_age).');
    expect(problems("deps.nope")).toEqual(['The repeating group "deps" has no field "nope".']);
    expect(problems("deps.dep_age.x")).toEqual(['"deps.dep_age" has no fields inside it, so "deps.dep_age.x" doesn\'t exist.']);
  });

  it("handles repeating-group scope from inside", () => {
    expect(problems("dep_age >= 5 and age > 60", inGroup)).toEqual([]);
    expect(deps("dep_age >= 5 and age > 60", inGroup)).toEqual(["age", "dep_age"]);
    expect(problems("$index + 1", inGroup)).toEqual([]);
    expect(deps("$index", inGroup)).toEqual([]);
    expect(problems("count(deps)", inGroup)).toEqual([]);
    expect(problems("dep_age.x", inGroup)).toEqual(['"dep_age" has no fields inside it, so "dep_age.x" doesn\'t exist.']);
  });

  it("only allows $index inside a group, and as a plain number", () => {
    expect(problems("$index")).toEqual(["$index can only be used inside a repeating group."]);
    expect(problems("$index.a", inGroup)).toEqual(["$index is a number and has no fields."]);
  });

  it("rejects paths into fields that have no parts", () => {
    expect(problems("age.years")).toEqual(['"age" has no fields inside it, so "age.years" doesn\'t exist.']);
  });

  it("requires a literal, safe pattern for matches()", () => {
    expect(problems("matches(first_name, '^[A-Z]')")).toEqual([]);
    expect(problems("matches(first_name, first_name)")).toEqual(["matches() needs this argument written in quotes."]);
    expect(problems("matches(first_name, '(a+)+')")[0]).toContain("Nested repetition");
    expect(problems("matches(first_name)")).toEqual(["matches() takes exactly 2 arguments."]);
  });

  it("warns when comparing a choice field with a label instead of a value", () => {
    const issues = checkExpression('state == "Indiana"', top, index).issues;
    expect(issues).toEqual([
      { code: "unknown_option", severity: "warning", message: '"Indiana" is an option label. Compare with its value instead: "IN".', span: { start: 9, end: 18 } },
    ]);
    expect(problems('"Texas" != state')).toEqual(['"state" has no option with the value "Texas".']);
    expect(problems('state in ["IN", "Ohio"]')).toEqual(['"Ohio" is an option label. Compare with its value instead: "OH".']);
    expect(problems('state not in ["IN"]')).toEqual([]);
    expect(problems('colour == "_other"')).toEqual([]);
    expect(problems('first_name == "Indiana"')).toEqual([]);
    expect(problems('"IN" in state')).toEqual([]);
  });
});

describe("expressionSites", () => {
  it("finds expressions and template placeholders with their scope", () => {
    const def = form([], {
      pages: [
        {
          id: "p",
          title: "Hi {{n}}",
          visibleIf: "n > 0",
          sections: [
            {
              id: "s",
              title: "{{n}}",
              description: "{{ n + 1 }}",
              visibleIf: "n > 1",
              fields: [
                { id: "n", type: "number", label: "N", requiredIf: "true", validations: [{ expr: "n < 10", message: "Small" }] },
                { id: "d", type: "date", label: "D {{n}}", description: "{{n}}", min: "today()", max: "2030-01-01" },
                calc("c", "n * 2"),
                { id: "t", type: "content", body: "{{c}}" },
                { id: "g", type: "group", label: "G", rowLabel: "Row {{$index}}", visibleIf: "n > 2", fields: [text("x", { visibleIf: "$index > 0" })] },
              ],
            },
          ],
        },
      ],
      settings: { confirmation: { title: "Thanks {{n}}", message: "{{c}}" } },
    });
    const sites = expressionSites(def).map((s) => `${s.path.join(".")} ${s.role} ${s.scope.group?.id ?? "-"} [${s.source}] @${s.offset}`);
    expect(sites).toEqual([
      "pages.0.title other - [n] @5",
      "pages.0.visibleIf visibility - [n > 0] @0",
      "pages.0.sections.0.title other - [n] @2",
      "pages.0.sections.0.description other - [n + 1] @3",
      "pages.0.sections.0.visibleIf visibility - [n > 1] @0",
      "pages.0.sections.0.fields.0.requiredIf other - [true] @0",
      "pages.0.sections.0.fields.0.validations.0.expr other - [n < 10] @0",
      "pages.0.sections.0.fields.1.label other - [n] @4",
      "pages.0.sections.0.fields.1.description other - [n] @2",
      "pages.0.sections.0.fields.1.min other - [today()] @0",
      "pages.0.sections.0.fields.2.expr value - [n * 2] @0",
      "pages.0.sections.0.fields.3.body other - [c] @2",
      "pages.0.sections.0.fields.4.visibleIf visibility - [n > 2] @0",
      "pages.0.sections.0.fields.4.rowLabel other g [$index] @6",
      "pages.0.sections.0.fields.4.fields.0.visibleIf visibility g [$index > 0] @0",
      "settings.confirmation.title other - [n] @9",
      "settings.confirmation.message other - [c] @2",
    ]);
  });
});

describe("analyzeForm", () => {
  const issues = (def: FormDefinition) => analyzeForm(def).issues.map((i) => `${i.code} @ ${i.path.join(".")}${i.span ? ` [${i.span.start},${i.span.end}]` : ""}`);

  it("reports issues at the expression's path, with spans offset inside templates", () => {
    const def = form([text("name", { label: "Hi {{nmae}}" })]);
    expect(issues(def)).toEqual(["unknown_field @ pages.0.sections.0.fields.0.label [5,9]"]);
  });

  it("reports unclosed and empty placeholders", () => {
    expect(issues(form([text("a", { label: "Hi {{a" })]))).toEqual(["unclosed_placeholder @ pages.0.sections.0.fields.0.label [3,5]"]);
    expect(issues(form([text("a", { description: "x {{}}" })]))).toEqual(["empty_placeholder @ pages.0.sections.0.fields.0.description [2,6]"]);
    expect(issues(form([], { settings: { confirmation: { message: "{{ }}" } } }))).toEqual(["empty_placeholder @ settings.confirmation.message [0,5]"]);
  });

  it("checks templates in every location", () => {
    const def = form([], {
      pages: [
        {
          id: "p",
          title: "{{a}}",
          sections: [
            {
              id: "s",
              title: "{{",
              description: "{{",
              fields: [{ id: "g", type: "group", label: "G", rowLabel: "{{", fields: [text("x", { label: "{{" })] }, { id: "t", type: "content", body: "{{" }],
            },
          ],
        },
      ],
      settings: { confirmation: { title: "{{" } },
    });
    expect(issues(def).map((i) => i.split(" @ ")[0])).toEqual([
      "unknown_field",
      ...Array(6).fill("unclosed_placeholder"),
    ]);
  });

  it("orders fields so dependencies come first", () => {
    const def = form([calc("total", "a + b"), { id: "a", type: "number", label: "A" }, text("shown", { visibleIf: "total > 3" }), { id: "b", type: "number", label: "B" }]);
    const { order, issues: found } = analyzeForm(def);
    expect(found).toEqual([]);
    expect(order).toEqual(["a", "b", "total", "shown"]);
  });

  it("makes fields depend on their page, section and group visibility", () => {
    const def = form([], {
      pages: [
        { id: "p1", sections: [{ id: "s1", fields: [text("a"), text("b")] }] },
        {
          id: "p2",
          visibleIf: "a == 'x'",
          sections: [{ id: "s2", visibleIf: "b == 'y'", fields: [{ id: "g", type: "group", label: "G", visibleIf: "a != ''", fields: [text("c")] }, text("d")] }],
        },
      ],
    });
    const { dependencies } = analyzeForm(def);
    expect([...dependencies.get("g")!].sort()).toEqual(["a", "b"]);
    expect([...dependencies.get("c")!].sort()).toEqual(["g"]);
    expect([...dependencies.get("d")!].sort()).toEqual(["a", "b"]);
    expect([...dependencies.get("a")!]).toEqual([]);
  });

  it("ignores requiredIf, validations and templates for ordering", () => {
    const def = form([text("a", { requiredIf: "b == 'x'", label: "{{b}}" }), text("b", { validations: [{ expr: "a != ''", message: "m" }] })]);
    expect(analyzeForm(def).issues).toEqual([]);
  });

  it("detects a field that hides itself", () => {
    expect(issues(form([text("a", { visibleIf: "a == 'x'" })]))).toEqual(["cycle @ pages.0.sections.0.fields.0"]);
  });

  it("detects visibility and calculation cycles and names the chain", () => {
    const def = form([calc("a", "b + 1"), calc("b", "c + 1"), text("c", { visibleIf: "a > 0" })]);
    const found = analyzeForm(def).issues;
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toBe("Circular logic: a → b → c → a. A field's visibility or calculation can't depend on itself.");
  });

  it("detects cycles through page visibility", () => {
    const def = form([], { pages: [{ id: "p", visibleIf: "a == 'x'", sections: [{ id: "s", fields: [text("a")] }] }] });
    expect(issues(def)).toEqual(["cycle @ pages.0.sections.0.fields.0"]);
  });

  it("allows a group's fields to count the group's rows", () => {
    const def = form([{ id: "g", type: "group", label: "G", fields: [text("x", { visibleIf: "count(g) > 1" }), calc("y", "sum(g.z)"), { id: "z", type: "number", label: "Z" }] }]);
    const result = analyzeForm(def);
    expect(result.issues).toEqual([]);
    expect(result.order).toEqual(["g", "x", "z", "y"]);
  });

  it("detects a cycle through a group column", () => {
    const def = form([{ id: "g", type: "group", label: "G", fields: [text("x", { visibleIf: "count(g.x) > 1" })] }]);
    expect(issues(def)).toEqual(["cycle @ pages.0.sections.0.fields.0.fields.0"]);
  });

  it("reports each cycle once", () => {
    const def = form([text("a", { visibleIf: "b == '1'" }), text("b", { visibleIf: "a == '1'" }), text("c", { visibleIf: "a == '1' and b == '1'" })]);
    expect(analyzeForm(def).issues.filter((i) => i.code === "cycle")).toHaveLength(1);
  });
});

describe("topologicalOrder", () => {
  it("keeps document order for independent nodes", () => {
    expect(topologicalOrder(["c", "b", "a"], new Map()).order).toEqual(["c", "b", "a"]);
  });

  it("ignores dependencies on unknown nodes gracefully", () => {
    const deps = new Map([["a", new Set(["zzz"])]]);
    expect(topologicalOrder(["a"], deps)).toEqual({ order: ["zzz", "a"], cycles: [] });
  });
});
