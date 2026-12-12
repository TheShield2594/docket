import { describe, expect, it } from "vitest";
import { checkStructure, indexForm } from "../src/schema";
import { form } from "./helpers";

const codes = (def: Parameters<typeof checkStructure>[0]) => checkStructure(def).map((i) => `${i.code} @ ${i.path.join(".")}`);
const text = (id: string) => ({ id, type: "text" as const, label: id });

describe("checkStructure", () => {
  it("passes a well-formed form", () => {
    expect(checkStructure(form([text("a"), text("b")]))).toEqual([]);
  });

  it("finds duplicate field IDs anywhere in the form, including inside groups", () => {
    const def = form([text("a"), { id: "g", type: "group", label: "G", fields: [text("a"), text("b"), text("b")] }]);
    expect(codes(def)).toEqual(["duplicate_field_id @ pages.0.sections.0.fields.1.fields.0.id", "duplicate_field_id @ pages.0.sections.0.fields.1.fields.2.id"]);
  });

  it("finds duplicates across pages, and duplicate page and section IDs", () => {
    const def = form([], {
      pages: [
        { id: "p", sections: [{ id: "s", fields: [text("x")] }] },
        { id: "p", sections: [{ id: "s", fields: [text("x")] }] },
      ],
    });
    expect(codes(def)).toEqual(["duplicate_page_id @ pages.1.id", "duplicate_section_id @ pages.1.sections.0.id", "duplicate_field_id @ pages.1.sections.0.fields.0.id"]);
  });

  it("doesn't confuse a field ID with a page or section ID", () => {
    const def = form([], { pages: [{ id: "contact", sections: [{ id: "contact", fields: [text("contact")] }] }] });
    expect(checkStructure(def)).toEqual([]);
  });

  it("finds duplicate option values", () => {
    const def = form([{ id: "d", type: "dropdown", label: "D", options: [{ value: "a", label: "A" }, { value: "a", label: "Also A" }] }]);
    expect(codes(def)).toEqual(["duplicate_option @ pages.0.sections.0.fields.0.options.1.value"]);
  });

  it("reserves <id>_other when a choice field allows Other", () => {
    const opts = [{ value: "a", label: "A" }];
    expect(codes(form([{ id: "color", type: "single_choice", label: "C", options: opts, allowOther: true }, text("color_other")]))).toEqual([
      "reserved_other_key @ pages.0.sections.0.fields.1.id",
    ]);
    expect(codes(form([{ id: "color", type: "multi_choice", label: "C", options: opts, allowOther: true }, text("color_other")]))).toHaveLength(1);
    expect(checkStructure(form([{ id: "color", type: "single_choice", label: "C", options: opts }, text("color_other")]))).toEqual([]);
  });

  it("checks min/max pairs", () => {
    expect(codes(form([{ id: "t", type: "text", label: "T", minLength: 5, maxLength: 2 }]))).toEqual(["invalid_range @ pages.0.sections.0.fields.0.minLength"]);
    expect(codes(form([{ id: "t", type: "long_text", label: "T", minLength: 5, maxLength: 2 }]))).toHaveLength(1);
    expect(codes(form([{ id: "n", type: "number", label: "N", min: 5, max: 1 }]))).toEqual(["invalid_range @ pages.0.sections.0.fields.0.min"]);
    expect(codes(form([{ id: "g", type: "group", label: "G", minRows: 3, maxRows: 2, fields: [text("x")] }]))).toEqual(["invalid_range @ pages.0.sections.0.fields.0.minRows"]);
    expect(checkStructure(form([{ id: "n", type: "number", label: "N", min: 1, max: 1 }]))).toEqual([]);
  });

  it("checks multi-choice selection limits against the options", () => {
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
    expect(codes(form([{ id: "m", type: "multi_choice", label: "M", options, minSelected: 2, maxSelected: 1 }]))).toContain("invalid_range @ pages.0.sections.0.fields.0.minSelected");
    expect(codes(form([{ id: "m", type: "multi_choice", label: "M", options, minSelected: 3 }]))).toEqual(["invalid_range @ pages.0.sections.0.fields.0.minSelected"]);
    expect(checkStructure(form([{ id: "m", type: "multi_choice", label: "M", options, minSelected: 3, allowOther: true }]))).toEqual([]);
  });

  it("checks literal date bounds", () => {
    expect(codes(form([{ id: "d", type: "date", label: "D", min: "2026-02-30" }]))).toEqual(["invalid_date @ pages.0.sections.0.fields.0.min"]);
    expect(codes(form([{ id: "d", type: "date", label: "D", max: "2026-13-01" }]))).toEqual(["invalid_date @ pages.0.sections.0.fields.0.max"]);
    expect(codes(form([{ id: "d", type: "date", label: "D", min: "2026-02-01", max: "2026-01-01" }]))).toEqual(["invalid_range @ pages.0.sections.0.fields.0.min"]);
    expect(checkStructure(form([{ id: "d", type: "date", label: "D", min: "today()", max: "2030-01-01" }]))).toEqual([]);
  });

  it("rejects unsafe text patterns", () => {
    expect(codes(form([{ id: "t", type: "text", label: "T", pattern: "^(a+)+$" }]))).toEqual(["unsafe_pattern @ pages.0.sections.0.fields.0.pattern"]);
  });

  it("requires a currency for currency formatting", () => {
    expect(codes(form([{ id: "c", type: "calculated", label: "C", expr: "1", format: "currency" }]))).toEqual(["missing_currency @ pages.0.sections.0.fields.0.currency"]);
  });

  it("checks statuses", () => {
    expect(codes(form([], { settings: { docket: { statuses: ["new", "new"] } } }))).toEqual(["duplicate_status @ settings.docket.statuses.1"]);
    expect(codes(form([], { settings: { docket: { statuses: ["new", "approved"] } } }))).toEqual(["duplicate_status @ settings.docket.outcomes.0"]);
    expect(codes(form([], { settings: { respondentEdit: { enabled: true, untilStatus: "closed" } } }))).toEqual(["unknown_status @ settings.respondentEdit.untilStatus"]);
    expect(checkStructure(form([], { settings: { respondentEdit: { enabled: true, untilStatus: "in_review" } } }))).toEqual([]);
  });

  it("reserves the inbox's own groups and checks reason rules against outcomes", () => {
    expect(codes(form([], { settings: { docket: { statuses: ["new", "closed"], outcomes: ["decided", "approved"], reasonRequiredFor: [] } } }))).toEqual([
      "reserved_status @ settings.docket.statuses.1",
      "reserved_status @ settings.docket.outcomes.0",
    ]);
    expect(codes(form([], { settings: { docket: { reasonRequiredFor: ["rejected", "denied"] } } }))).toEqual(["unknown_outcome @ settings.docket.reasonRequiredFor.1"]);
    expect(checkStructure(form([], { settings: { docket: { outcomes: ["granted", "denied", "withdrawn"], reasonRequiredFor: ["denied", "withdrawn"] } } }))).toEqual([]);
  });
});

describe("indexForm", () => {
  it("indexes every field with its container, in document order", () => {
    const def = form([text("a"), { id: "g", type: "group", label: "G", fields: [text("x"), text("y")] }, text("b")]);
    const index = indexForm(def);
    expect(index.order).toEqual(["a", "g", "x", "y", "b"]);
    expect(index.fields.get("x")!.group!.id).toBe("g");
    expect(index.fields.get("a")!.group).toBe(null);
    expect(index.fields.get("y")!.path).toEqual(["pages", 0, "sections", 0, "fields", 1, "fields", 1]);
    expect(index.fields.get("b")!.section.id).toBe("s1");
    expect(index.fields.get("b")!.page.id).toBe("p1");
  });

  it("keeps the first of duplicate IDs", () => {
    const def = form([{ id: "a", type: "text", label: "First" }, { id: "a", type: "text", label: "Second" }]);
    expect(indexForm(def).fields.get("a")!.field.label).toBe("First");
    expect(indexForm(def).order).toEqual(["a"]);
  });
});
