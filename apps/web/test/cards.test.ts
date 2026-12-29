import type { EntityRef } from "@platform/team/model";
import type { TableField } from "@platform/team/table";
import { describe, expect, it } from "vitest";
import { factsOf, picturesOf } from "../lib/cards";

const files: TableField = { id: "f", name: "Photos", type: "files" };
const url: TableField = { id: "u", name: "Picture", type: "url" };
const file = (id: string, title: string): EntityRef => ({ kind: "file", id, title, href: `/files/${id}`, isPrivate: false });

describe("a gallery's pictures", () => {
  it("are the files that may be one and can be seen, first to last", () => {
    const refs = { "file:a": file("a", "Terms.pdf"), "file:b": file("b", "Front.JPG"), "file:c": file("c", "back.webp"), "file:d": file("d", "logo.svg") };
    expect(picturesOf(files, ["file:a", "file:hidden", "file:b", "file:c", "file:d"], refs)).toEqual(["/api/files/b?view", "/api/files/c?view"]);
  });
  it("are at web addresses, and nothing else that looks like one", () => {
    expect(picturesOf(url, "https://x.test/a.png", {})).toEqual(["https://x.test/a.png"]);
    for (const bad of ["javascript:alert(1)", "data:image/svg+xml,<svg/>", "x"]) expect(picturesOf(url, bad, {})).toEqual([]);
  });
  it("are none without a field or a value", () => {
    expect(picturesOf(undefined, "https://x.test/a.png", {})).toEqual([]);
    expect(picturesOf(url, undefined, {})).toEqual([]);
  });
});

describe("what a card says", () => {
  const fields = ["a", "b", "c", "d", "e", "g"].map((id): TableField => ({ id, name: id, type: "text" }));
  const row = { id: "row_1", name: "x", written: false, data: { a: "1", c: "1", d: "1", e: "1", g: "1" } };
  it("is the first four things filled in, or all of those someone chose", () => {
    const view = { layout: "gallery", filters: [], sorts: [] } as const;
    expect(factsOf(row, fields, { ...view, filters: [], sorts: [] }).map((f) => f.id)).toEqual(["a", "c", "d", "e"]);
    expect(factsOf(row, fields, { ...view, filters: [], sorts: [], columns: [{ id: "a" }] })).toHaveLength(5);
  });
});
