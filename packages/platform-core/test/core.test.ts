import { describe, expect, it } from "vitest";
import { ModuleRegistry, defineModule, idTime, isId, newId } from "../src";

describe("ids", () => {
  it("makes prefixed, time-sortable IDs", () => {
    const a = newId("rsp", 1_700_000_000_000);
    const b = newId("rsp", 1_700_000_000_001);
    expect(a).toMatch(/^rsp_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a < b).toBe(true);
    expect(idTime(a)?.getTime()).toBe(1_700_000_000_000);
    expect(newId("rsp")).not.toBe(newId("rsp"));
  });

  it("recognises IDs", () => {
    const id = newId("frm");
    expect(isId(id)).toBe(true);
    expect(isId(id, "frm")).toBe(true);
    expect(isId(id, "rsp")).toBe(false);
    for (const bad of [1, "frm", "frm_short", "FRM_01JF8Z3W9XKQ0000000000000", "frm_U1JF8Z3W9XKQ00000000000000", "_01JF8Z3W9XKQ000000000000"]) {
      expect(isId(bad)).toBe(false);
    }
    expect(idTime("nope")).toBe(null);
  });

  it("rejects bad prefixes and times", () => {
    expect(() => newId("Rsp")).toThrow(/prefix/);
    expect(() => newId("rsp", -1)).toThrow(/time/);
    expect(() => newId("rsp", 1.5)).toThrow(/time/);
  });
});

describe("modules", () => {
  const docket = { id: "docket", name: "Docket", nav: [{ label: "Forms", href: "/docket" }], usageMetrics: ["responses"] };

  it("registers modules and builds the nav", () => {
    const reg = new ModuleRegistry().register(docket);
    expect(reg.get("docket")).toBe(docket);
    expect(reg.get("other")).toBeUndefined();
    expect(reg.list()).toEqual([docket]);
    expect(reg.nav()).toEqual([{ label: "Forms", href: "/docket" }]);
    expect(() => reg.register(docket)).toThrow(/already/);
  });

  it("checks manifests", () => {
    expect(() => defineModule({ ...docket, id: "Docket" })).toThrow(/Module ID/);
    expect(() => defineModule({ ...docket, nav: [{ label: "X", href: "/other" }] })).toThrow(/under \/docket/);
  });
});
