import { describe, expect, it } from "vitest";
import { validateFormDefinition } from "../src/validate";
import { formInput, householdInput } from "./helpers";

describe("validateFormDefinition", () => {
  it("accepts the example household benefits form", () => {
    const result = validateFormDefinition(householdInput());
    if (!result.ok) throw new Error(JSON.stringify(result.errors, null, 2));
    expect(result.warnings).toEqual([]);
    expect(result.index.fields.size).toBe(20);
    // `age` before the note that reads it; each dependent's age before the school question.
    const order = result.order;
    expect(order.indexOf("date_of_birth")).toBeLessThan(order.indexOf("age"));
    expect(order.indexOf("age")).toBeLessThan(order.indexOf("senior_note"));
    expect(order.indexOf("dep_age")).toBeLessThan(order.indexOf("dep_school"));
    expect(order.indexOf("household_size")).toBeLessThan(order.indexOf("income_per_person"));
  });

  it("round-trips: a validated definition validates again unchanged (portable export/import)", () => {
    const first = validateFormDefinition(householdInput());
    if (!first.ok) throw new Error("expected ok");
    const exported = JSON.parse(JSON.stringify(first.definition));
    const second = validateFormDefinition(exported);
    expect(second.ok && second.definition).toEqual(first.definition);
  });

  it("reports shape errors with readable codes and paths", () => {
    const result = validateFormDefinition(formInput([{ id: "Bad", type: "text", label: "x", colour: "red" } as never]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => `${e.code} @ ${e.path.join(".")}`).sort()).toEqual([
      "invalid_format @ pages.0.sections.0.fields.0.id",
      "unknown_property @ pages.0.sections.0.fields.0",
    ]);
  });

  it("reports structural errors before checking logic", () => {
    const result = validateFormDefinition(formInput([{ id: "a", type: "text", label: "A", visibleIf: "nope" }, { id: "a", type: "text", label: "A" }]));
    expect(!result.ok && result.errors.map((e) => e.code)).toEqual(["duplicate_field_id"]);
  });

  it("reports logic errors", () => {
    const result = validateFormDefinition(formInput([{ id: "a", type: "text", label: "A", visibleIf: "b > 1" }]));
    expect(!result.ok && result.errors.map((e) => e.code)).toEqual(["unknown_field"]);
  });

  it("passes with warnings, which don't block saving", () => {
    const result = validateFormDefinition(
      formInput([
        { id: "s", type: "dropdown", label: "S", options: [{ value: "IN", label: "Indiana" }] },
        { id: "t", type: "text", label: "T", visibleIf: "s == 'Indiana'" },
      ]),
    );
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.code)).toEqual(["unknown_option"]);
  });

  it("keeps warnings alongside errors", () => {
    const result = validateFormDefinition(
      formInput([
        { id: "s", type: "dropdown", label: "S", options: [{ value: "IN", label: "Indiana" }] },
        { id: "t", type: "text", label: "T", visibleIf: "s == 'Indiana' and zz" },
      ]),
    );
    expect(result.ok).toBe(false);
    expect(result.warnings).toHaveLength(1);
  });

  it("rejects input that isn't an object", () => {
    expect(validateFormDefinition(null).ok).toBe(false);
    expect(validateFormDefinition("form").ok).toBe(false);
  });
});
