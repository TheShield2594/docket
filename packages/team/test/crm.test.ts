import { describe, expect, it } from "vitest";
import { cleanCrmView, cleanTags, crmViewFrom, crmViewQuery, fitsCrmView, readCrmValue, sameCrmView, sortCrm, webAddress, type CrmField, type CrmRecord } from "../src/crm";

const f = (id: string, type: CrmField["type"], options: string[] = []): CrmField => ({ id, name: id, type, options });
const fields = [f("size", "number"), f("tier", "choice", ["Gold", "Silver"]), f("vip", "check"), f("since", "date"), f("site", "url"), f("memo", "text")];
const rec = (name: string, o: Partial<CrmRecord> = {}): CrmRecord => ({ name, stage: "lead", tags: [], ownerId: null, followUpOn: null, custom: {}, createdAt: new Date(0), updatedAt: new Date(0), ...o });
const who = { me: "u1", today: "2026-03-10" };

describe("the team's own fields", () => {
  it("read what people type, and say what doesn't fit", () => {
    const read = (id: string, v: string) => readCrmValue(fields.find((x) => x.id === id)!, v);
    expect([read("size", " 1,250.5 "), read("tier", "gold"), read("vip", "on"), read("vip", ""), read("since", "2028-02-29"), read("site", "acme.org/x"), read("memo", " ")]).toEqual([{ value: 1250.5 }, { value: "Gold" }, { value: true }, { value: undefined }, { value: "2028-02-29" }, { value: "https://acme.org/x" }, { value: undefined }]);
    for (const [id, v] of [["size", "lots"], ["tier", "Bronze"], ["since", "2027-02-29"], ["site", "javascript:alert(1)"]] as const) expect(read(id, v)).toHaveProperty("problem");
  });
  it("only take web addresses that can't run anything", () => {
    expect([webAddress("example.com:8080/a"), webAddress("http://a.test")]).toEqual(["https://example.com:8080/a", "http://a.test/"]);
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "https://user@evil.test", "nothing", ""]) expect(webAddress(bad)).toBeNull();
  });
});

describe("tags", () => {
  it("are kept once, as they were first written", () => expect(cleanTags([" VIP ", "vip", "a,b", ""], ["Vip"])).toEqual(["Vip", "a b"]));
});

describe("views", () => {
  const view = cleanCrmView({ q: "ada", stage: "active", tag: "VIP", owner: "me", followUp: "due", fields: { size: "3", "bad id": "x" }, sort: "followUp", desc: true });
  it("fit in an address and come back the same", () => {
    expect(crmViewFrom(Object.fromEntries(crmViewQuery(view, "v1")))).toEqual(view);
    expect(view.fields).toEqual({ size: "3" });
    expect(sameCrmView(view, { ...view })).toBe(true);
    expect(sameCrmView(view, { ...view, desc: false })).toBe(false);
  });
  it("aren't the same only because they read the same in a row", () => {
    expect(sameCrmView(cleanCrmView({ q: "a&stage=lead" }), cleanCrmView({ q: "a", stage: "lead" }))).toBe(false);
    expect(sameCrmView(cleanCrmView({ q: "a" }), cleanCrmView({ q: " a " }))).toBe(true);
  });
  it("make the best of nonsense", () => {
    for (const x of [null, 5, "x", { stage: "boss", followUp: "constructor", fields: [], sort: 9 }]) expect(cleanCrmView(x)).toMatchObject({ stage: undefined, followUp: undefined, fields: {}, sort: "name", desc: false });
  });
  it("narrow down", () => {
    const r = rec("Ada", { stage: "active", tags: ["vip"], ownerId: "u1", followUpOn: "2026-03-10", custom: { size: 3, tier: "Gold", vip: true, memo: "Likes tea" } });
    const fits = (v: object, x = r) => fitsCrmView(x, cleanCrmView(v), fields, who);
    expect(fits(view)).toBe(true);
    for (const v of [{ stage: "lead" }, { tag: "x" }, { owner: "none" }, { followUp: "none" }, { fields: { size: "4" } }, { fields: { tier: "Silver" } }, { fields: { vip: "no" } }, { fields: { since: "2026-01-01" } }]) expect(fits(v), JSON.stringify(v)).toBe(false);
    for (const v of [{ fields: { memo: "TEA" } }, { fields: { vip: "yes" } }, { followUp: "set" }]) expect(fits(v), JSON.stringify(v)).toBe(true);
    expect([fits({ fields: { vip: "no" } }, rec("B")), fits({ followUp: "due" }, rec("B", { followUpOn: "2026-03-11" })), fits({ owner: "none" }, rec("B"))]).toEqual([true, false, true]);
  });
  it("sort with empty ones last either way", () => {
    const rows = [rec("b", { custom: { size: 10 } }), rec("a"), rec("C", { custom: { size: 9 } })];
    const names = (sort: string, desc = false) => sortCrm(rows, { sort, desc }, fields).map((r) => r.name);
    expect([names("name"), names("size"), names("size", true), names("gone")]).toEqual([["a", "b", "C"], ["C", "b", "a"], ["b", "C", "a"], ["a", "b", "C"]]);
  });
});
