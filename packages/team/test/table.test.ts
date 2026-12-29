import { describe, expect, it } from "vitest";
import { momentIn, prepare } from "../src/formula";
import { alsoWith, cleanView, columnsOf, grouped, NO_VALUE, pageOfGroups, periodOf, shownFields, conditions, display, fromText, hrefOf, matches, NAME, opsFor, readDuration, readPasted, sameNumber, sayDuration, sayNumber, sorted, TABLE_LIMITS, toText, upgradeView, type Filter, type FilterNode, type Layout, type Named, type RowData, type SavedConfig, type Sort, type TableField, type Words } from "../src/table";

const fields: TableField[] = [
  { id: "n", name: "Cost", type: "number" },
  { id: "c", name: "State", type: "choice", options: [{ id: "open", name: "Open" }, { id: "done", name: "Done" }] },
  { id: "d", name: "Due", type: "date" },
  { id: "p", name: "Who", type: "person" },
];
const words: Words = { me: "u1", person: (id) => ({ u1: "Ann", u2: "Bo" })[id] ?? "", link: (p) => ({ "note:1": "Plan" })[p] };
const row = (name: string, data: RowData): Named => ({ name, data });
const rows = [
  row("a", { n: 1, c: "done", d: "2027-01-01", p: "u1" }),
  row("b", { n: 2, c: "open", d: "2027-01-01", p: "u2" }),
  row("c", { n: 2, c: "done", d: "2026-12-01" }),
  row("d", { c: "open", p: "u1" }),
];
const view = (x: Partial<SavedConfig>) => cleanView(upgradeView({ layout: "table", filters: [], ...x }), fields);
const names = (x: Partial<SavedConfig>, all = rows, of = fields) => {
  const v = cleanView(upgradeView({ layout: "table", filters: [], ...x }), of);
  return sorted(all.filter((r) => matches(r, of, v, "u1")), of, v.sorts, words).map((r) => r.name).join("");
};
const is = (field: string, op: Filter["op"], value?: string): Filter => ({ field, op, value });

describe("views saved before there were groups and several sorts", () => {
  const old: SavedConfig = { layout: "board", filters: [is("n", "more", "1"), is("c", "is", "done")], sort: { field: "d", desc: true }, groupBy: "c" };
  it("open as they were, and what's stored isn't touched", () => {
    const stored = structuredClone(old);
    expect(view(stored)).toEqual({ layout: "board", filters: old.filters, sorts: [{ field: "d", desc: true }], groupBy: "c", dateBy: "d" });
    expect(stored).toEqual(old);
    expect(names(old)).toBe("c");
    expect(names({ sort: { field: "n", desc: true } })).toBe("bcad");
  });
  it("upgrade once and stay that way", () => {
    const once = upgradeView(old);
    expect(upgradeView(once)).toEqual(once);
    expect(upgradeView({ layout: "table", filters: [] })).toEqual({ layout: "table", filters: [], sorts: [] });
    expect(upgradeView({ layout: "table", sorts: [], sort: { field: "n", desc: false }, filters: undefined as never })).toEqual({ layout: "table", filters: [], sorts: [] });
  });
});

describe("nested filters", () => {
  it("need all, or any, at every level", () => {
    expect(names({ filters: [is("c", "is", "open"), is("n", "filled")] })).toBe("b");
    expect(names({ any: true, filters: [is("c", "is", "open"), is("n", "filled")] })).toBe("abcd");
    expect(names({ filters: [is("n", "is", "2"), { any: true, of: [is("p", "is", "me"), is("d", "before", "2027-01-01")] }] })).toBe("c");
    expect(names({ any: true, filters: [{ any: false, of: [is("c", "is", "open"), is("p", "is", "me")] }, { any: false, of: [is("c", "is", "done"), is("n", "less", "2")] }] })).toBe("ad");
    expect(names({ any: true, filters: [] })).toBe("abcd");
  });
  it("give the same rows in the same order in every layout", () => {
    const x: Partial<SavedConfig> = { filters: [{ any: true, of: [is("n", "more", "1"), is("p", "is", "me")] }], sorts: [{ field: "c", desc: false }, { field: "n", desc: true }] };
    for (const layout of ["table", "board", "calendar", "timeline"] as Layout[]) {
      expect(view({ ...x, layout }).layout).toBe(layout);
      expect(names({ ...x, layout })).toBe("bdca");
    }
  });
  it("leave out what no longer fits, and groups with nothing left", () => {
    const v = view({ any: true, filters: [is("gone", "filled"), { any: true, of: [is("n", "has", "1"), { any: false, of: [is("d", "is", "soon")] }] }, { any: true, of: [is("n", "is", "1"), is("x", "is", "1")] }] });
    expect(v).toMatchObject({ any: true, filters: [{ any: true, of: [is("n", "is", "1")] }] });
  });
  it("only go so deep, and so far", () => {
    const deep = (n: number): FilterNode => (n ? { any: false, of: [deep(n - 1)] } : is("n", "filled"));
    expect(conditions(view({ filters: [deep(TABLE_LIMITS.nested)] }).filters)).toHaveLength(1);
    expect(view({ filters: [deep(TABLE_LIMITS.nested + 2)] }).filters).toEqual([]);
    expect(conditions(view({ filters: [{ any: true, of: Array.from({ length: 99 }, () => is("n", "filled")) }] }).filters)).toHaveLength(TABLE_LIMITS.filters + 2);
  });
  it("take one more that has to be so, whatever they were", () => {
    const v = alsoWith(view({ any: true, filters: [is("c", "is", "open"), is("n", "is", "1")] }), [is("d", "empty")]);
    expect(names(v)).toBe("d");
    // Also when there's no more room for people to add any themselves.
    const deep = (n: number): FilterNode => (n ? { any: true, of: [is("p", "is", "me"), deep(n - 1)] } : is("n", "is", "2"));
    const most: Partial<SavedConfig> = { any: true, filters: [deep(3), ...Array.from({ length: 46 }, () => is("n", "is", "2"))] };
    expect(names(most)).toBe("abcd");
    const undated = alsoWith(view(most), [is("d", "empty"), is("n", "empty")]);
    expect(names(undated)).toBe("d");
    expect(conditions(view(undated).filters)).toHaveLength(52);
    expect(alsoWith(undated, [is("d", "empty")])).toEqual(undated);
  });
});

describe("several sorts", () => {
  const by = (...sorts: Sort[]) => names({ sorts });
  it("go by the next where the first is the same, with empty cells last either way", () => {
    expect(by({ field: "n", desc: false }, { field: "c", desc: false })).toBe("abcd");
    expect(by({ field: "n", desc: true }, { field: "c", desc: true })).toBe("cbad");
    expect(by({ field: "d", desc: false }, { field: NAME, desc: true })).toBe("cbad");
    expect(by({ field: "p", desc: true }, { field: "n", desc: false })).toBe("badc");
    expect(by({ field: "c", desc: false })).toBe("bdac");
  });
  it("use each field once, and only ones there are", () => {
    expect(view({ sorts: [{ field: "n", desc: false }, { field: "gone", desc: false }, { field: "n", desc: true }] }).sorts).toEqual([{ field: "n", desc: false }]);
  });
});

describe("lookups", () => {
  const there: TableField[] = [
    { id: "price", name: "Price", type: "number", format: "GBP" },
    { id: "tags", name: "Tags", type: "choices", options: [{ id: "x", name: "Red" }, { id: "y", name: "Blue" }] },
    { id: "about", name: "About", type: "link" },
    { id: "ok", name: "OK", type: "checkbox" },
    { id: "twice", name: "Twice", type: "formula", formula: "[price] * 2" },
    { id: "back", name: "Back", type: "rows", relation: { id: "r", side: "b", database: "here", field: "to" } },
    { id: "n", name: "How many", type: "total", total: { via: "back", how: "count" } },
    { id: "when", name: "Added", type: "created" },
  ];
  const look = (of: string): TableField => ({ id: of, name: `Their ${of}`, type: "lookup", lookup: { via: "to", of } });
  const own: TableField[] = [{ id: "to", name: "Parts", type: "rows", relation: { id: "r", side: "a", database: "there", field: "back" } }, ...["price", "tags", "about", "ok", "twice", "back", "n", "when", "name", "gone"].map(look), { id: "f", name: "F", type: "formula", formula: "count([price])" }];
  const p = prepare(own, new Map([["there", there]]));
  const field = (id: string) => p.fields.find((f) => f.id === id)!;
  const linked: Record<string, Named> = {
    "row:1": { ...row("Bolt", { price: 5, tags: ["x", "y"], about: "note:1", ok: true }), createdAt: new Date("2026-12-31T23:30:00Z") },
    "row:2": row("Nut", { price: 0, tags: ["y"], about: "note:2" }),
    "row:3": row("", {}),
  };
  const fill = (to: string[]) => p.fill(row("x", to.length ? { to } : {}), { today: "2027-01-01", tz: "Europe/Paris", person: words.person, linked: (x) => linked[x] });
  const say = (r: Named, id: string) => display(r.data[id], field(id), words);
  const both = fill(["row:1", "row:2", "row:3", "row:gone"]);

  it("show each linked row's value, as its own field shows it", () => {
    expect(both.data.price).toEqual(["5", "0"]);
    expect(say(both, "price")).toBe("£5.00, £0.00");
    expect(say(both, "tags")).toBe("Red, Blue, Blue");
    expect(say(both, "twice")).toBe("10, 0");
    expect(say(both, NAME)).toBe("Bolt, Nut");
    expect(say(both, "ok")).toBe("Yes");
    expect(say(both, "when")).toBe("2027-01-01 00:30");
    expect(both.data.f).toBe(2);
    expect(fill([]).data).toEqual({ f: 0 });
  });
  it("say nothing of what the person can't see", () => {
    expect(say(both, "about")).toBe("Plan, Deleted, or you can't see it");
  });
  it("can't go round, or show what's gone", () => {
    expect(field("back").broken).toContain("uses linked rows itself");
    expect(field("n").broken).toContain("uses linked rows itself");
    expect(field("gone").broken).toContain("deleted");
    expect(prepare(own, new Map()).fields.find((f) => f.id === "price")!.broken).toContain("gone");
  });
  it("filter by any value, and with “isn't” by none", () => {
    const all = [{ ...both, name: "a" }, { ...fill(["row:2"]), name: "b" }, { ...fill(["row:3"]), name: "c" }];
    const at = (...filters: Filter[]) => names({ filters }, all, p.fields);
    expect(at(is("price", "more", "3"))).toBe("a");
    expect(at(is("price", "is", "0"))).toBe("ab");
    expect(at(is("tags", "has", "x"))).toBe("a");
    expect(at(is("tags", "hasnt", "x"))).toBe("bc");
    expect(at(is("tags", "empty"))).toBe("c");
    expect(at(is("ok", "filled"))).toBe("a");
    expect(at(is(NAME, "is", "b"))).toBe("b");
    expect(opsFor(field("about"))).toEqual(["filled", "empty"]);
    expect(names({ sorts: [{ field: "price", desc: false }] }, all, p.fields)).toBe("bac");
  });
});

describe("kinds of field", () => {
  const read = (text: string, type: TableField["type"], format?: string) => fromText(text, type, { people: [], option: () => undefined, format });
  it("take web addresses that open a page, and nothing that runs", () => {
    expect(read("https://example.test/a b", "url")).toBeUndefined();
    expect(read("example.test/x", "url")).toBe("https://example.test/x");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", " JAVASCRIPT:alert(1)//.com", "ftp://x.test", "jo@example.test", "word"]) {
      expect(read(bad, "url")).toBeUndefined();
      expect(hrefOf("url", bad)).toBeUndefined();
    }
  });
  it("read email addresses and phone numbers", () => {
    expect(read("jo@example.test", "email")).toBe("jo@example.test");
    for (const bad of ["jo", "jo@x", "a@b.c, d@e.f", "Jo <jo@example.test>"]) expect(read(bad, "email")).toBeUndefined();
    expect(hrefOf("email", "jo+a@example.test")).toBe("mailto:jo%2Ba@example.test");
    expect(read("+44 (0)20 7946-0000 ext 12", "phone")).toBe("+44 (0)20 7946-0000 ext 12");
    expect(hrefOf("phone", "+44 20 7946 0000 x12")).toBe("tel:+442079460000");
    for (const bad of ["12", "call me", "1;2;3"]) expect(read(bad, "phone")).toBeUndefined();
  });
  it("read and show lengths of time and ratings", () => {
    expect(["1h 30m", "1:30", "90", "90 min", "2 hours", "0", "1h90", "1.5h", "-5", "x"].map(readDuration)).toEqual([90, 90, 90, 90, 120, 0, 150, undefined, undefined, undefined]);
    expect(readDuration(sayDuration(TABLE_LIMITS.minutes))).toBe(TABLE_LIMITS.minutes);
    expect([0, 45, 60, 1505].map(sayDuration)).toEqual(["0m", "45m", "1h", "25h 5m"]);
    expect(["3", "0", "6", "2.5"].map((t) => read(t, "rating"))).toEqual([3, undefined, undefined, undefined]);
    expect([sameNumber(3, "rating"), sameNumber(9, "rating"), sameNumber(1.5, "duration"), sameNumber(90, "duration")]).toEqual([3, undefined, undefined, 90]);
  });
  it("show money and percentages without changing the number", () => {
    const f: TableField = { id: "n", name: "N", type: "number", format: "GBP" };
    expect(display(1234.567, f, words)).toBe("£1,234.57");
    expect(toText(1234.567, f, { person: () => "", label: () => "" })).toBe("1234.567");
    expect([sayNumber(12.5, "percent"), sayNumber(3, "nope"), sayNumber(3)]).toEqual(["12.5%", "3", "3"]);
    expect([read("£1,234.50", "number", "GBP"), read("US$5", "number", "USD"), read("-3", "number", "EUR"), read("25%", "number", "percent"), read("£5", "number"), read("1,2", "number", "GBP")]).toEqual([1234.5, 5, -3, 25, undefined, undefined]);
  });
  it("say when a row was added where the person is", () => {
    const at = new Date("2026-12-31T23:30:05Z");
    expect([momentIn(at), momentIn(at, "Asia/Tokyo")]).toEqual(["2026-12-31 23:30:05", "2027-01-01 08:30:05"]);
    const known: TableField[] = [{ id: "a", name: "Added", type: "created" }, { id: "b", name: "By", type: "creator" }, { id: "e", name: "Changed by", type: "editor" }, { id: "s", name: "No", type: "serial" }, { id: "y", name: "Year", type: "formula", formula: "year([a])" }];
    const p = prepare(known, new Map());
    const r = p.fill({ name: "r", data: {}, number: 7, createdAt: at, createdBy: "u1", updatedAt: at, updatedBy: null }, { today: "2027-01-01", tz: "Asia/Tokyo", person: words.person, linked: () => undefined });
    expect(r.data).toEqual({ a: "2027-01-01 08:30:05", b: "u1", s: 7, y: 2027 });
    expect(names({ filters: [is("a", "is", "2027-01-01"), is("b", "is", "me"), is("s", "more", "6")] }, [r], p.fields)).toBe("r");
  });
});

describe("cells copied from a spreadsheet", () => {
  it("are read with their rows and columns", () => {
    expect(readPasted("a\tb\r\n1\t2\r\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(readPasted('"two\nlines"\t"say ""hi"""\n\t')).toEqual([["two\nlines", 'say "hi"'], ["", ""]]);
    expect(readPasted("a\n\nb")).toEqual([["a"], [""], ["b"]]);
    expect(readPasted('5" pipe\tx')).toEqual([['5" pipe', "x"]]);
    expect(readPasted('"5" pipe\tx')).toEqual([['"5" pipe', "x"]]);
  });
  it("aren't seen in a single value", () => {
    for (const one of ["hello", "hello\n", "", '"a"']) expect(readPasted(one)).toBeNull();
  });
});

describe("which fields a view shows", () => {
  const ids = (v: Partial<SavedConfig>, of = fields) => shownFields(of, view(v)).map((f) => f.id).join("");
  it("is all of them in the database's order for views from before this could be chosen", () => {
    for (const layout of ["table", "board"] as const) {
      const old = { layout, filters: [], sort: { field: "n", desc: true }, groupBy: "c" };
      expect(ids(old)).toBe("ncdp");
      expect(Object.keys(view(old)).sort()).toEqual(["dateBy", "filters", "groupBy", "layout", "sorts"]);
    }
  });
  it("keeps a view's own order, and leaves out what it hides", () => {
    expect(ids({ columns: [{ id: "p" }, { id: "n", hidden: true }, { id: "d" }] })).toBe("pdc");
    expect(columnsOf(fields, view({ columns: [{ id: "p", width: 220 }] }))[0]).toMatchObject({ hidden: false, width: 220 });
  });
  it("shows new fields, unless the view says not to", () => {
    const more = [...fields, { id: "x", name: "New", type: "text" } satisfies TableField];
    const columns = [{ id: "c" }, { id: "n" }, { id: "d" }, { id: "p" }];
    expect(ids({ columns }, more)).toBe("cndpx");
    expect(shownFields(more, view({ columns, hideNew: true })).map((f) => f.id).join("")).toBe("cndp");
    // With nothing chosen there's nothing to call new.
    expect(view({ hideNew: true }).hideNew).toBeUndefined();
  });
  it("drops fields that are gone, repeats, and widths that make no sense", () => {
    const columns = [{ id: "gone" }, { id: "p", width: 5 }, { id: "p", hidden: true }, { id: NAME, hidden: true, width: 9999 }, { id: "n", width: NaN }];
    expect(view({ columns }).columns).toEqual([{ id: "p", width: 80 }, { id: NAME, width: 800 }, { id: "n" }]);
    expect(view({ columns: "nonsense" as never }).columns).toBeUndefined();
    expect(view({ columns: [null as never, { id: "p" }] }).columns).toEqual([{ id: "p" }]);
  });
});

describe("rows in groups", () => {
  const more: TableField[] = [...fields, { id: "m", name: "Tags", type: "choices", options: [{ id: "x", name: "X" }, { id: "y", name: "Y" }] }, { id: "t", name: "Ticked", type: "checkbox" }, { id: "r", name: "Rows", type: "rows" }];
  const some = [row("a", { c: "done", m: ["x", "y"], t: true, d: "2026-12-28", p: "u2", r: ["note:1"] }), row("b", { c: "done", m: ["y"], d: "2027-01-03", p: "u1" }), row("c", { d: "2027-01-04", r: ["row:gone", "note:1"] })];
  const by = (field: string, x: object = {}) => grouped(some, more, { field, ...x }, words).map((g) => `${g.label}:${g.rows.map((r) => r.name).join("")}`);
  it("has one for each choice, and one for rows without", () => {
    expect(by("c")).toEqual(["Open:", "Done:ab", "No value:c"]);
    expect(by("c", { hideEmpty: true })).toEqual(["Done:ab", "No value:c"]);
    expect(by("c", { order: "down" })).toEqual(["Done:ab", "Open:", "No value:c"]);
    expect(by("c", { order: "most" })).toEqual(["Done:ab", "Open:", "No value:c"]);
    expect(by("c", { order: "fewest" })).toEqual(["Open:", "Done:ab", "No value:c"]);
  });
  it("shows a row in the group of each of its choices or linked rows", () => {
    expect(by("m")).toEqual(["X:a", "Y:ab", "No value:c"]);
    expect(by("r")).toEqual(["Deleted, or you can't see it:c", "Plan:ac", "No value:b"]);
  });
  it("goes by people and ticks", () => {
    expect(by("p")).toEqual(["Ann:b", "Bo:a", "No value:c"]);
    expect(by("t")).toEqual(["Ticked:a", "Not ticked:bc"]);
  });
  it("puts dates together by day, week or month", () => {
    expect(by("d")).toEqual(["December 2026:a", "January 2027:bc", "No value:"]);
    // Weeks start on Monday: the 28th of December and the 3rd of January are in one.
    expect(by("d", { per: "week" })).toEqual(["Week of 28 December 2026:ab", "Week of 4 January 2027:c", "No value:"]);
    expect(by("d", { per: "day", hideEmpty: true })).toHaveLength(3);
    // The Monday before the year 0.
    expect(periodOf("0000-01-01", "week")).toBe("-000001-12-27");
    expect([periodOf("2027-01-03", "week"), periodOf("2027-01-04", "week"), periodOf("2027-01-04 23:59:00", "day")]).toEqual(["2026-12-28", "2027-01-04", "2027-01-04"]);
  });
  it("keeps the view's order in each", () => {
    const up = grouped(sorted(some, more, [{ field: NAME, desc: true }], words), more, { field: "c" }, words);
    expect(up[1]!.rows.map((r) => r.name)).toEqual(["b", "a"]);
  });
  it("is dropped from a view when the field goes or becomes another kind, and views from before don't have it", () => {
    const g = { field: "c", per: "week" as const, order: "up" as const, closed: ["open", "open"], totals: { n: "sum" as const, d: "sum" as const, gone: "sum" as const } };
    expect(view({ group: g }).group).toEqual({ field: "c", closed: ["open"], totals: { n: "sum" } });
    expect(view({ group: { field: "n" } }).group).toBeUndefined();
    expect(view({ group: { field: "gone" } }).group).toBeUndefined();
    // A table has always had the field a board would use. That was never a group.
    expect(view({ groupBy: "c" }).group).toBeUndefined();
  });
  it("shows a page at a time, and nothing twice", () => {
    const groups = [["a", 3], ["b", 0], ["c", 4], ["d", 2], ["e", 0]].map(([key, n]) => ({ key: String(key), label: "", rows: Array.from({ length: Number(n) }, (_, i) => `${key}${i}`) }));
    const at = (page: number, closed: string[] = []) => pageOfGroups(groups, closed, page, 4);
    const say = (page: number, closed?: string[]) => at(page, closed).groups.map((g) => `${g.more ? "…" : ""}${g.key}${g.rows.length}/${g.count}`).join(" ");
    expect(at(1).pages).toBe(3);
    expect([say(1), say(2), say(3)]).toEqual(["a3/3 b0/0 c1/4", "…c3/4 d1/2", "…d1/2 e0/0"]);
    expect([say(1, ["c"]), say(2, ["c"])]).toEqual(["a3/3 b0/0 c0/4 d1/2", "…d1/2 e0/0"]);
    expect(say(1, ["a", "c", "d"])).toBe("a0/3 b0/0 c0/4 d0/2 e0/0");
    expect(at(99).page).toBe(3);
    expect(pageOfGroups([], [], 1, 4)).toEqual({ pages: 1, page: 1, groups: [] });
    expect(NO_VALUE).toBe("none");
  });
});

describe("a gallery", () => {
  const pictures: TableField[] = [...fields, { id: "u", name: "Picture", type: "url" }, { id: "f", name: "Files", type: "files" }];
  it("has a cover from files or a web address, and a size", () => {
    const g = (x: Partial<SavedConfig>) => cleanView(upgradeView({ layout: "gallery", filters: [], ...x }), pictures);
    expect(g({ cover: "u", size: "large" })).toMatchObject({ layout: "gallery", cover: "u", size: "large" });
    expect(g({ cover: "f" }).cover).toBe("f");
    for (const cover of ["n", "gone"]) expect(g({ cover }).cover).toBeUndefined();
    expect(g({ size: "huge" as never }).size).toBeUndefined();
    // It needs no field at all.
    expect(cleanView(upgradeView({ layout: "gallery", filters: [] }), []).layout).toBe("gallery");
  });
});
