import { NAME, type TableField, type ViewConfig } from "@platform/team/table";
import { describe, expect, it } from "vitest";
import { embedFrom } from "../lib/embed";
import { viewFrom, viewQuery, withColumns, withFolded, withMoved, withWidth } from "../lib/view";

const from = (query: string) => {
  const q = new URLSearchParams(query);
  return viewFrom(Object.fromEntries([...new Set(q.keys())].map((k) => [k, q.getAll(k)])));
};
const nested: ViewConfig = {
  layout: "board",
  any: true,
  filters: [{ field: "fld_1", op: "is", value: "a.b" }, { any: true, of: [{ field: NAME, op: "has", value: ")" }, { any: false, of: [{ field: "fld_2", op: "empty", value: undefined }] }] }, { field: "fld_3", op: "less", value: "3" }],
  sorts: [{ field: "fld_1", desc: true }, { field: NAME, desc: false }],
  groupBy: "fld_1",
  dateBy: undefined,
  endBy: undefined,
};

describe("a database's address", () => {
  it("still reads those from before there were groups and several sorts", () => {
    expect(from("view=viw_1&layout=table&sort=-fld_1&f=fld_1.is.x&f=name.has.y.z")).toMatchObject({ layout: "table", filters: [{ field: "fld_1", op: "is", value: "x" }, { field: "name", op: "has", value: "y.z" }], sorts: [{ field: "fld_1", desc: true }] });
    expect(from("view=viw_1")).toBeUndefined();
  });
  it("says groups and several sorts, and reads them again", () => {
    expect(from(viewQuery(nested).toString())).toEqual(nested);
  });
  it("reads something out of brackets that don't pair", () => {
    expect(from("layout=table&f=)&f=(any&f=a.is.1&f=(all")?.filters).toEqual([{ any: true, of: [{ field: "a", op: "is", value: "1" }, { any: false, of: [] }] }]);
  });
  it("goes into a note whole", () => {
    const e = embedFrom(`https://x.test/databases/dbs_1?${viewQuery(nested, "viw_1")}&at=2027-01`, "https://x.test")!;
    expect(from(e.query)).toEqual(nested);
    expect(e.query).not.toContain("at=");
  });
});

describe("how a view shows its fields", () => {
  const fields: TableField[] = ["fld_a", "fld_b", "fld_c"].map((id) => ({ id, name: id, type: "text" }));
  const plain: ViewConfig = { layout: "table", filters: [], sorts: [] };
  const full: ViewConfig = {
    ...plain,
    columns: [{ id: NAME, width: 300 }, { id: "fld_b", hidden: true }, { id: "fld_a", width: 120 }, { id: "fld_c", hidden: true, width: 200 }],
    hideNew: true,
    freeze: true,
    group: { field: "fld_b", per: "week", order: "most", hideEmpty: true, closed: ["none", "2026-12-28", "note:nte_1"], totals: { fld_a: "sum", fld_c: "filled" } },
    cover: "fld_c",
    size: "large",
  };
  it("is in its address, and goes into a note with it", () => {
    expect(from(viewQuery(full).toString())).toEqual({ ...full, any: undefined, groupBy: undefined, dateBy: undefined, endBy: undefined });
    expect(from(embedFrom(`https://x.test/databases/dbs_1?${viewQuery(full)}`, "https://x.test")!.query)).toMatchObject(full);
  });
  it("isn't mentioned when nothing was chosen", () => {
    expect(viewQuery(plain).toString()).toBe("layout=table");
    expect(Object.keys(from("layout=table")!)).not.toContain("columns");
  });
  it("fits fifty fields in what a note can hold", () => {
    const columns = Array.from({ length: 50 }, (_, i) => ({ id: `fld_${String(i).padStart(26, "0")}`, hidden: true, width: 200 }));
    expect(embedFrom(`https://x.test/databases/dbs_1?${viewQuery({ ...plain, columns })}`, "https://x.test")).not.toBeNull();
  });
  it("can hide, widen and move one without touching the rest", () => {
    const wide = withWidth(plain, fields, "fld_b", 200);
    expect(wide.columns).toEqual([{ id: "fld_a" }, { id: "fld_b", width: 200 }, { id: "fld_c" }]);
    expect(withWidth(wide, fields, NAME, 400).columns![0]).toEqual({ id: NAME, width: 400 });
    expect(withWidth(wide, fields, "fld_b", undefined)).toEqual(plain);
    expect(withMoved(wide, fields, "fld_c", "fld_a").columns!.map((c) => c.id)).toEqual(["fld_c", "fld_a", "fld_b"]);
    expect(withMoved(wide, fields, "fld_a", "fld_c").columns!.map((c) => c.id)).toEqual(["fld_b", "fld_c", "fld_a"]);
    expect(withMoved(plain, fields, "gone", "fld_a")).toBe(plain);
  });
  it("follows the database again once it's the same", () => {
    expect(withColumns({ ...plain, columns: [{ id: "fld_a", hidden: true }] }, fields, fields.map((f) => ({ id: f.id })))).toEqual(plain);
  });
  it("keeps a choice of every field for cards, until it's taken back", () => {
    const all = fields.map((f) => ({ id: f.id }));
    const cards: ViewConfig = { ...plain, layout: "gallery" };
    expect(withColumns({ ...cards, columns: [{ id: "fld_a", hidden: true }] }, fields, all).columns).toEqual(all);
    expect(withColumns({ ...cards, columns: all }, fields, [])).toEqual(cards);
  });
  it("folds one group and opens it again", () => {
    const g = { ...plain, group: { field: "fld_b" } };
    expect(withFolded(withFolded(g, "x", true), "x", true).group!.closed).toEqual(["x"]);
    expect(withFolded(withFolded(g, "x", true), "x", false).group!.closed).toEqual([]);
    expect(withFolded(plain, "x", true)).toBe(plain);
  });
});
