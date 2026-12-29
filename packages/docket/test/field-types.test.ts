import { describe, expect, it } from "vitest";
import { checkAnswers, evaluateForm, prefillAnswers, processSubmission, type PreparedForm } from "../src/engine";
import { timeText } from "../src/engine/text";
import { diffForPublish, MAX_DRAWING, type FormDefinitionInput } from "../src/schema";
import { answerColumns, cellText } from "../src/server/export";
import { answerText, receiptSections, teamItems } from "../src/ui/renderer/receipt-text";
import { validateFormDefinition } from "../src/validate";
import { form, formInput } from "./helpers";

type Fields = Parameters<typeof formInput>[0];
const today = "2026-12-12";

function prepare(fields: Fields, extra: Partial<FormDefinitionInput> = {}): PreparedForm {
  const r = validateFormDefinition(formInput(fields, extra));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r;
}
const send = (f: PreparedForm, answers: unknown) => processSubmission(f, answers, { today });
/** The message for one answer to one field, or null if it's fine. */
const problem = (field: Fields[number], value: unknown) => {
  const f = prepare([field]);
  return checkAnswers(f, evaluateForm(f, { x: value }, { today }), { x: value })[0]?.message ?? null;
};
const options = [
  { value: "a", label: "Apples & pears" },
  { value: "b", label: "Bread" },
  { value: "c", label: "Cheese" },
];

describe("time", () => {
  it("is checked against the clock and the field's limits", () => {
    const field = { id: "x", type: "time", label: "When", min: "09:00", max: "17:30" } as const;
    expect(problem(field, "09:00")).toBe(null);
    for (const bad of ["25:00", "9:00", "09:60", 9]) expect(problem(field, bad)).toBe("Enter a real time.");
    expect(problem(field, "08:59")).toBe("Enter a time no earlier than 9:00 AM.");
    expect(problem(field, "17:31")).toBe("Enter a time no later than 5:30 PM.");
    expect(problem({ ...field, required: true }, undefined)).toBe("Enter a time.");
    expect(timeText("nonsense")).toBe("nonsense");
  });
  it("can't have its limits the wrong way round, or that aren't times", () => {
    expect(validateFormDefinition(formInput([{ id: "x", type: "time", label: "T", min: "10:00", max: "09:00" }]))).toMatchObject({ ok: false, errors: [{ code: "invalid_range" }] });
    expect(validateFormDefinition(formInput([{ id: "x", type: "time", label: "T", min: "9am" }])).ok).toBe(false);
  });
});

describe("rating", () => {
  it("takes whole scores on its scale", () => {
    const nps = { id: "x", type: "rating", label: "Recommend?", min: 0, max: 10 } as const;
    for (const ok of [0, 10]) expect(problem(nps, ok)).toBe(null);
    for (const bad of [-1, 11, 2.5, "3"]) expect(problem(nps, bad)).toBe("Choose from 0 to 10.");
    expect(problem({ ...nps, look: "stars" }, 0)).toBe("Choose from 1 to 10.");
    expect(problem({ id: "x", type: "rating", label: "R", required: true }, undefined)).toBe("Choose a score.");
  });
  it("counts as a number in logic", () => {
    const f = prepare([
      { id: "x", type: "rating", label: "R" },
      { id: "why", type: "text", label: "Why {{ x }}?", visibleIf: "x <= 2" },
    ]);
    const s = evaluateForm(f, { x: 2 }, { today });
    expect(s.fields.why!.visible).toBe(true);
    expect(s.render("{{ x }}")).toBe("2");
    expect(evaluateForm(f, { x: 2.5 }, { today }).fields.x!.value).toBe(null);
  });
});

describe("ranking", () => {
  const field = { id: "x", type: "ranking", label: "Order", options } as const;
  it("needs every option, once", () => {
    expect(problem(field, ["c", "a", "b"])).toBe(null);
    expect(problem(field, ["c"])).toBe("Put all 3 in order. There is 1 so far.");
    expect(problem(field, ["c", "c", "a"])).toBe("Put all 3 in order. There are 2 so far.");
    expect(problem(field, "c")).toBe("Put the options in order.");
    expect(problem({ ...field, required: true }, [])).toBe("Put the options in order.");
  });
  it("forgets options the form no longer has", () => {
    const f = prepare([field]);
    expect(send(f, { x: ["c", "gone", "a", "b"] })).toMatchObject({ ok: true, data: { x: ["c", "a", "b"] } });
    expect(evaluateForm(f, { x: ["gone"] }, { today }).data).toEqual({});
  });
  it("can't offer the same thing twice", () => {
    expect(validateFormDefinition(formInput([{ ...field, options: [options[0]!, options[0]!] }]))).toMatchObject({ ok: false, errors: [{ code: "duplicate_option" }] });
  });
});

describe("address", () => {
  const field = { id: "x", type: "address", label: "Where", askCountry: true } as const;
  const full = { line1: "1 High St", city: "Leeds", country: "UK" };
  it("needs its first line, town, and country if asked", () => {
    expect(problem(field, full)).toBe(null);
    expect(problem(field, { city: "Leeds" })).toBe("Enter the first line of the address.");
    expect(problem(field, { line1: "1 High St" })).toBe("Enter the town or city.");
    expect(problem(field, { line1: "1 High St", city: "Leeds" })).toBe("Enter the country.");
    expect(problem(field, { ...full, region: "x".repeat(201) })).toMatch(/200 characters/);
    expect(problem(field, "1 High St")).toBe("Enter an address.");
    // All blank is the same as unanswered.
    expect(problem(field, { line1: " " })).toBe(null);
    expect(problem({ ...field, required: true }, { line1: " " })).toBe("Enter an address.");
  });
  it("is stored trimmed, with known parts only, and reads as one line in logic", () => {
    const f = prepare([field]);
    const s = send(f, { x: { ...full, line1: " 1 High St ", line2: "", evil: "x" } });
    expect(s.data).toEqual({ x: full });
    expect(s.state.fields.x!.value).toBe("1 High St, Leeds, UK");
    expect(evaluateForm(f, { x: { line1: "" } }, { today }).data).toEqual({});
  });
});

describe("signature", () => {
  const field = { id: "x", type: "signature", label: "Sign" } as const;
  it("needs a typed name, with or without a drawing", () => {
    expect(problem(field, { name: "Ada" })).toBe(null);
    expect(problem(field, { name: "Ada", drawing: "M1 2L30 40" })).toBe(null);
    expect(problem(field, { name: " ", drawing: "M1 2L30 40" })).toBe("Type your name as well as drawing your signature.");
    expect(problem(field, "Ada")).toBe("Type your name to sign.");
    expect(problem(field, { name: "x".repeat(201) })).toMatch(/200 characters/);
    expect(problem({ ...field, required: true }, { name: "" })).toBe("Type your name to sign.");
  });
  it("only takes drawings made of lines", () => {
    for (const drawing of ['M1 2"/><script>', "M1 2A5 5 0 0 0 1 1", 7, `M1 1${"L10 10".repeat(MAX_DRAWING / 6)}`]) {
      expect(problem(field, { name: "Ada", drawing })).toBe("Clear the drawing and draw your signature again.");
      expect(evaluateForm(prepare([field]), { x: { name: "Ada", drawing } }, { today }).data).toEqual({ x: { name: "Ada" } });
    }
  });
});

describe("answers in other text", () => {
  const f = prepare([
    { id: "food", type: "dropdown", label: "Food", options },
    { id: "pets", type: "multi_choice", label: "Pets", options, allowOther: true },
    { id: "order", type: "ranking", label: "Order", options },
    { id: "at", type: "time", label: "At" },
    { id: "home", type: "address", label: "Home" },
    { id: "sign", type: "signature", label: "Sign" },
    { id: "secret", type: "dropdown", label: "Secret", options, visibleIf: 'food == "b"' },
    { id: "kids", type: "group", label: "Kids", rowLabel: "{{ kid_food }}", fields: [{ id: "kid_food", type: "dropdown", label: "Food", options }] },
  ]);
  const s = evaluateForm(
    f,
    {
      food: "a",
      pets: ["b", "_other"],
      pets_other: "<b>Newt</b>",
      order: ["c", "a", "b"],
      at: "14:05",
      home: { line1: "1 High St", city: "Leeds" },
      sign: { name: "Ada" },
      secret: "b",
      kids: [{ _rowId: "r1", kid_food: "c" }],
    },
    { today },
  );
  it("say what people chose, not what's stored", () => {
    expect(s.render("{{ food }}; {{pets}}; {{order}}")).toBe("Apples & pears; Bread, Other: <b>Newt</b>; Cheese, Apples & pears, Bread");
    expect(s.render("{{at}} at {{home}}, {{sign}}")).toBe("2:05 PM at 1 High St, Leeds, Ada");
    expect(s.render("{{ kid_food }}", { group: "kids", rowIndex: 0 })).toBe("Cheese");
  });
  it("still use the stored value in logic, and say nothing for hidden or unanswered ones", () => {
    expect(s.render('{{ if(food == "a", "yes", "no") }}')).toBe("yes");
    expect(s.render("[{{ secret }}] [{{ kid_food }}] [{{ nope }}] [{{ 1 + }}]")).toBe("[] [] [] []");
    expect(evaluateForm(f, {}, { today }).render("[{{food}}{{pets}}{{order}}{{at}}{{home}}{{sign}}]")).toBe("[]");
  });
});

describe("hidden fields", () => {
  const fields: Fields = [
    { id: "source", type: "hidden", label: "Source", prefill: { param: "utm_source" } },
    { id: "ref", type: "hidden", label: "Reference" },
    { id: "name", type: "text", label: "Name" },
  ];
  it("are read from the link, by parameter or by ID", () => {
    const read = (f: Parameters<typeof prepare>[0], params: Record<string, string | string[]>) => prefillAnswers(prepare(f), { params }, { today: "2026-12-12" });
    expect(read(fields, { utm_source: "  news\n letter ", ref: ["one", "two"], name: "Not hidden", other: "x" })).toEqual({ source: "news letter", ref: "one" });
    expect(read(fields, { source: "by ID doesn't count when there's a parameter", ref: "" })).toEqual({});
    expect(read(fields, { ref: "x".repeat(900) }).ref).toHaveLength(500);
    expect(read([{ id: "a", type: "hidden", label: "A", prefill: { param: "toString" } }], {})).toEqual({});
  });
  it("are kept wherever they are in the form, work in logic, and never cause an error", () => {
    const f = prepare([], {
      pages: [
        { id: "p1", sections: [{ id: "s1", fields: [{ id: "more", type: "text", label: "More", visibleIf: 'source == "ad"' }] }] },
        { id: "p2", visibleIf: "false", sections: [{ id: "s2", fields: [fields[0]!] }] },
      ],
    });
    const s = send(f, { source: "ad" });
    expect(s).toMatchObject({ ok: true, data: { source: "ad" } });
    expect(s.state.fields.more!.visible).toBe(true);
    expect(send(f, { source: { a: 1 } })).toMatchObject({ ok: true, data: {} });
  });
  it("are listed for the team and not for the respondent", () => {
    const f = prepare([...fields, { id: "score", type: "calculated", label: "Score", expr: "1 + 1", display: "hidden" }]);
    const { state } = send(f, { source: "<ad>", name: "Ada" });
    expect(JSON.stringify(receiptSections(f, state))).not.toMatch(/ad>|Score|Reference/);
    expect(teamItems(f, state)).toEqual([
      { id: "source", label: "Source", text: "<ad>" },
      { id: "score", label: "Score", text: "2" },
    ]);
  });
  it("can't be in a repeating group", () => {
    expect(validateFormDefinition(formInput([{ id: "g", type: "group", label: "G", fields: [fields[0]!] } as never])).ok).toBe(false);
  });
});

describe("publishing them", () => {
  const rating = (extra: object = {}) => form([{ id: "x", type: "rating", label: "R", ...extra }]);
  it("says a new one is added, and stops an ID changing type", () => {
    const before = form([{ id: "x", type: "text", label: "X" }]);
    for (const type of ["time", "rating", "ranking", "address", "signature", "hidden"] as const) {
      const make = (id: string) => ({ id, type, label: "New", ...(type === "ranking" ? { options } : {}) }) as Fields[number];
      expect(diffForPublish([before], form([{ id: "x", type: "text", label: "X" }, make("y")]))).toMatchObject({ blocked: false, changes: [{ kind: "field_added", id: "y" }] });
      expect(diffForPublish([before], form([make("x")]))).toMatchObject({ blocked: true, changes: [{ kind: "type_changed", severity: "blocked" }] });
    }
  });
  it("warns when a scale changes, or a ranking loses an option", () => {
    expect(diffForPublish([rating()], rating({ min: 0, max: 10 })).changes).toMatchObject([{ kind: "scale_changed", severity: "warning", message: expect.stringContaining("1–5 to 0–10") }]);
    expect(diffForPublish([rating()], rating({ look: "stars", max: 5 })).changes).toEqual([]);
    const ranking = (o: typeof options) => form([{ id: "x", type: "ranking", label: "R", options: o }]);
    expect(diffForPublish([ranking(options)], ranking(options.slice(0, 2))).changes).toMatchObject([{ kind: "option_removed", severity: "warning" }]);
  });
});

describe("reading them back", () => {
  it("in words", () => {
    const f = prepare([
      { id: "order", type: "ranking", label: "O", options },
      { id: "stars", type: "rating", label: "S" },
      { id: "sign", type: "signature", label: "Sign" },
      { id: "home", type: "address", label: "H" },
      { id: "at", type: "time", label: "T" },
    ]);
    const data = { order: ["b", "a", "c"], stars: 4, sign: { name: "Ada", drawing: "M1 1L2 2" }, home: { line1: "1 High St", city: "Leeds" }, at: "00:30" };
    const said = [...f.index.fields.values()].map((e) => answerText(e.field, data));
    expect(said).toEqual(["1. Bread\n2. Apples & pears\n3. Cheese", "4 out of 5", "Ada", "1 High St, Leeds", "12:30 AM"]);
    expect([...f.index.fields.values()].map((e) => answerText(e.field, { home: {}, sign: {}, order: [] }))).toEqual(Array(5).fill("Not answered"));
    expect(receiptSections(f, evaluateForm(f, data, { today }))[0]!.items.find((i) => i.id === "sign")).toMatchObject({ text: "Ada", drawing: "M1 1L2 2" });
  });
  it("in exports, with a column for each part of an address", () => {
    const def = form([
      { id: "home", type: "address", label: "H" },
      { id: "src", type: "hidden", label: "Source" },
      { id: "kids", type: "group", label: "K", fields: [{ id: "school", type: "address", label: "S" }] },
    ]);
    const data = { home: { line1: "1 High St", city: "Leeds" }, src: "ad", kids: [{ _rowId: "r", school: { line1: "2 Low St", city: "York" } }] };
    const { headers, cells } = answerColumns([def], [data]);
    const row = Object.fromEntries(headers.map((h, i) => [h, cells(data)[i]]));
    expect(row).toMatchObject({ "home.line1": "1 High St", "home.postcode": "", src: "ad", "kids.1.school.city": "York" });
    expect(cells({}).join("")).toBe("");
    expect(cellText({ name: "Ada", drawing: "M1 1" })).toBe("Ada");
  });
});
