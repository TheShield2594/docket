import { describe, expect, it } from "vitest";
import { prepare, toIds, toNames } from "../src/formula";
import type { RowData, TableField } from "../src/table";

const fields: TableField[] = [
  { id: "f_n", name: "Price", type: "number" },
  { id: "f_m", name: "Amount", type: "number" },
  { id: "f_t", name: "Note [old]", type: "text" },
  { id: "f_d", name: "Due", type: "date" },
  { id: "f_e", name: "End", type: "date" },
  { id: "f_c", name: "Done", type: "checkbox" },
  { id: "f_s", name: "Size", type: "choice", options: [{ id: "o1", name: "Big" }] },
  { id: "f_p", name: "Who", type: "person" },
  { id: "f_f", name: "Files", type: "files" },
];
const data: RowData = { f_n: 0.1, f_m: 3, f_t: "Hello @[Ann](user:u1)", f_d: "2027-01-31", f_s: "o1", f_p: "u1", f_f: ["file:1", "file:2"] };
const run = (formula: string, d = data) => {
  const all: TableField[] = [...fields, { id: "x", name: "X", type: "formula", formula: toIds(formula, fields) }];
  const p = prepare(all, null);
  const f = p.fields.at(-1)!;
  if (f.broken) throw new Error(f.broken);
  return p.fill({ name: "Row", data: d }, { today: "2027-02-02", person: () => "Ann", linked: () => undefined }).data.x;
};

describe("formulas", () => {
  it("calculates", () => {
    const right: [string, unknown][] = [
      ["1 + 2 * 3", 7],
      ["(1 + 2) * 3", 9],
      ["10 - 2 - 3", 5],
      ["-[Amount] + 1", -2],
      ["2 - -3", 5],
      ["[Price] * [Amount]", 0.3],
      ["[price]+0.2", 0.3],
      ["123456789012345 + 0", 123456789012345],
      ["round(9007199254740991, 3)", 9007199254740991],
      ["1 / 0", undefined],
      ["round(2.5)", 3],
      ["round(-2.5)", -3],
      ["round(1.005, 2)", 1.01],
      ["floor(-1.5) + ceil(1.2) + abs(-1)", 1],
      ["min(3, 1, 2) + max([Amount], 1)", 4],
      ["min([Due], [End])", "2027-01-31"],
      ["[Due] + 1", "2027-02-01"],
      ["today() - [Due]", 2],
      ["days([Due], today())", 2],
      ["[Due] - 31", "2026-12-31"],
      ["[Due] + 99999999", undefined],
      ["[End] + 1", undefined],
      ["year([Due]) * 100 + month([Due])", 202701],
      ['date("2027-02-30")', undefined],
      ['[Name] & ": " & [Size] & " " & [Amount]', "Row: Big 3"],
      ["[Note \\[old\\]]", "Hello @Ann"],
      ['if([Who] = "ann", "hers", "not")', "hers"],
      ['if([End] < today(), "late")', undefined],
      ["empty([End])", true],
      ["empty([Files])", undefined],
      ["count([Files])", 2],
      ["not([Done])", true],
      ["[Done] = false", true],
      ["and([Amount] > 2, or([Done], [Price] <> 1))", true],
      ['contains([Note \\[old\\]], "HELLO")', true],
      ['upper("a""b") & length("é")', 'A"B1'],
      ['number("12.50") + 1', 13.5],
      ['number("x")', undefined],
      ['"[Price]"', "[Price]"],
    ];
    for (const [f, is] of right) expect(run(f), f).toEqual(is);
  });

  it("says what's wrong", () => {
    const wrong: [string, string][] = [
      ["", "Write a formula"],
      ["Price * 2", "no function called price()"],
      ["[Cost]", "no field called “Cost”"],
      ["1 +", "stops too soon"],
      ["(1", "never closed"],
      ["1 2", "can't be there"],
      ["min(1", "Expected a comma"],
      ["round()", "takes 1 to 2"],
      ['"a" + "b"', "Use &"],
      ['[Price] = "a"', "can't be compared"],
      ["if([Price], 1, 2)", "needs yes or no"],
      ['if(true, 1, "a")', "same kind"],
      ["[Files]", "count() and empty()"],
      ["constructor(1)", "no function"],
      ["1; 2", "doesn't make sense"],
      ['"open', "doesn't make sense"],
      ["(".repeat(60) + "1" + ")".repeat(60), "too many brackets"],
      ["1+".repeat(600) + "1", "1,000 characters"],
    ];
    for (const [f, why] of wrong) expect(() => run(f), f).toThrow(why);
  });

  it("keeps names whatever is in them", () => {
    const text = '[Price] & "[Due]" & [Note \\[old\\]] & [Name]';
    const ids = toIds(text, fields);
    expect(ids).toBe('[f_n] & "[Due]" & [f_t] & [name]');
    expect(toNames(ids, fields)).toBe(text);
    expect(toNames("[gone]", fields)).toBe("[a deleted field]");
  });

  it("works through other formulas in any order, and not in circles", () => {
    const f = (id: string, formula: string): TableField => ({ id, name: id, type: "formula", formula });
    const p = prepare([f("a", "[b] + 1"), f("b", "[c] * 2"), f("c", "3")], null);
    expect(p.fill({ name: "", data: {} }, { today: "2027-01-01", person: () => "", linked: () => undefined }).data).toEqual({ a: 7, b: 6, c: 3 });
    expect(prepare([f("a", "[b]"), f("b", "[a]")], null).fields.every((x) => x.broken?.includes("circle"))).toBe(true);
    // Doubling the text again and again stays small.
    const long = prepare([f("t0", '"abcdefghij"'), ...Array.from({ length: 40 }, (_, i) => f(`t${i + 1}`, `[t${i}] & [t${i}]`))], null);
    expect(String(long.fill({ name: "", data: {} }, { today: "2027-01-01", person: () => "", linked: () => undefined }).data["t40" as never])).toHaveLength(5000);
  });
});
