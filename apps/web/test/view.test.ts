import { NAME, type ViewConfig } from "@platform/team/table";
import { describe, expect, it } from "vitest";
import { embedFrom } from "../lib/embed";
import { viewFrom, viewQuery } from "../lib/view";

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
