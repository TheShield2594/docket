import { describe, expect, it } from "vitest";
import { diffForPublish, type FormDefinition } from "../src/schema";
import { form, householdInput } from "./helpers";
import { formDefinitionSchema } from "../src/schema";

type Fields = Parameters<typeof form>[0];
const opts = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
];
const base: Fields = [
  { id: "name", type: "text", label: "Name" },
  { id: "pick", type: "single_choice", label: "Pick", options: opts },
  { id: "g", type: "group", label: "People", fields: [{ id: "who", type: "text", label: "Who" }] },
  { id: "intro", type: "content", body: "Hello" },
];
const v1 = form(base);
const kinds = (published: FormDefinition[], draft: FormDefinition) =>
  diffForPublish(published, draft).changes.map((c) => `${c.severity}:${c.kind}:${c.id}`);

describe("diffForPublish", () => {
  it("has nothing to compare on first publish", () => {
    expect(diffForPublish([], v1)).toEqual({ firstPublish: true, changes: [], blocked: false });
  });

  it("finds no changes when nothing that matters changed", () => {
    const same = form(base.map((f) => (f.type === "content" ? { ...f, body: "Changed text" } : f)));
    expect(diffForPublish([v1], same)).toEqual({ firstPublish: false, changes: [], blocked: false });
  });

  it("warns when responses will be deleted sooner", () => {
    const keeping = (days: number | null) => form(base, { settings: { retention: { deleteAfterDays: days } } });
    expect(kinds([keeping(90)], keeping(30))).toEqual(["warning:retention_shorter:retention"]);
    expect(diffForPublish([keeping(90)], keeping(1)).changes[0]!.message).toMatch(/deleted 1 day after they're sent, not 90 days/);
    expect(kinds([v1], keeping(30))).toEqual(["warning:retention_shorter:retention"]);
    expect(kinds([keeping(30)], keeping(90))).toEqual([]);
    expect(kinds([keeping(30)], keeping(null))).toEqual([]);
  });

  it("lists added and removed fields", () => {
    const draft = form([...base.filter((f) => f.id !== "name"), { id: "email", type: "email", label: "Email" }]);
    expect(kinds([v1], draft)).toEqual(["warning:field_removed:name", "info:field_added:email"]);
  });

  it("blocks type changes that don't fit saved answers, allows ones that do", () => {
    const draft = form([{ ...base[0]!, type: "number" } as Fields[number], { ...base[1]!, type: "dropdown" } as Fields[number], base[2]!]);
    const d = diffForPublish([v1], draft);
    expect(d.blocked).toBe(true);
    expect(d.changes.map((c) => `${c.severity}:${c.kind}:${c.id}`)).toEqual(["blocked:type_changed:name", "info:type_changed:pick"]);
    expect(d.changes[0]!.message).toContain("from short text to number");
  });

  it("blocks moving a field into or out of a repeating group", () => {
    const draft = form([
      { id: "pick", type: "single_choice", label: "Pick", options: opts },
      { id: "g", type: "group", label: "People", fields: [{ id: "name", type: "text", label: "Name" }] },
      { id: "who", type: "text", label: "Who" },
    ]);
    expect(kinds([v1], draft)).toEqual(["blocked:group_changed:name", "blocked:group_changed:who"]);
  });

  it("blocks reusing an ID from an older version for a different shape", () => {
    const v2 = form(base.filter((f) => f.id !== "name"));
    const back = form([{ id: "name", type: "number", label: "Name" }, ...base.slice(1)]);
    expect(kinds([v1, v2], back)).toEqual(["blocked:id_reused:name"]);
    const sameShape = form(base);
    const d = diffForPublish([v1, v2], sameShape);
    expect(d.changes.map((c) => c.kind)).toEqual(["field_added"]);
    expect(d.changes[0]!.message).toContain("version 1 will show again");
  });

  it("reports option, required and label changes", () => {
    const draft = form([
      { id: "name", type: "text", label: "Full name", required: true },
      { id: "pick", type: "single_choice", label: "Pick", options: [opts[0]!, { value: "c", label: "C" }] },
      base[2]!,
    ]);
    expect(kinds([v1], draft)).toEqual([
      "warning:option_removed:pick",
      "info:now_required:name",
      "info:label_changed:name",
      "info:option_added:pick",
    ]);
  });

  it("warns when workflow stages or decisions are removed", () => {
    const real = formDefinitionSchema.parse(householdInput());
    const draft = structuredClone(real);
    draft.settings.docket.statuses = ["new"];
    draft.settings.docket.outcomes = ["approved", "withdrawn"];
    draft.settings.docket.reasonRequiredFor = [];
    expect(kinds([real], draft)).toEqual(["warning:status_removed:in_review", "warning:outcome_removed:rejected"]);
  });
});
