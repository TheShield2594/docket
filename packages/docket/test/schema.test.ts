import { describe, expect, it } from "vitest";
import { DEFAULT_OUTCOMES, DEFAULT_STATUSES, fileRefSchema, formDefinitionSchema, isIsoDate, participantSchema, responseMetaSchema, storesValue, isChoiceField, FIELD_TYPES } from "../src/schema";
import { form, formInput, householdInput } from "./helpers";

const parse = (input: unknown) => formDefinitionSchema.safeParse(input);
const messages = (input: unknown) => {
  const r = parse(input);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("form definition shape", () => {
  it("accepts the example form from the proposal", () => {
    const r = parse(householdInput());
    expect(r.success).toBe(true);
  });

  it("applies defaults for settings and theme", () => {
    const def = form([{ id: "a", type: "text", label: "A" }]);
    expect(def.settings.display).toEqual({ mode: "auto", progress: "steps" });
    expect(def.settings.saveAndResume).toEqual({ enabled: true, expiresDays: 30 });
    expect(def.settings.spam).toEqual({ honeypot: true, rateLimitPerHour: 20, captcha: "none" });
    expect(def.settings.branding.showFooter).toBe(true);
    expect(def.settings.retention.deleteAfterDays).toBe(null);
    expect(def.settings.confirmation).toEqual({ title: "Thank you", message: "Your response has been recorded.", redirectUrl: null });
    expect(def.settings.docket).toEqual({ statuses: [...DEFAULT_STATUSES], outcomes: [...DEFAULT_OUTCOMES], reasonRequiredFor: ["rejected"], defaultAssignee: null });
    expect(def.theme).toMatchObject({ font: "system", radius: "md", colors: { primary: "#2F5D50" } });
  });

  it("keeps partially specified nested settings and fills the rest", () => {
    const def = form([], { settings: { spam: { captcha: "altcha" }, confirmation: { title: "Thanks, {{name}}" } } });
    expect(def.settings.spam).toEqual({ honeypot: true, rateLimitPerHour: 20, captcha: "altcha" });
    expect(def.settings.confirmation.title).toBe("Thanks, {{name}}");
  });

  it("requires schemaVersion 1", () => {
    expect(messages({ ...formInput([]), schemaVersion: 2 })[0]).toMatch(/^schemaVersion/);
    const { schemaVersion: _, ...rest } = formInput([]);
    expect(parse(rest).success).toBe(false);
  });

  it("requires a title and at least one page with one section", () => {
    expect(parse({ ...formInput([]), title: "" }).success).toBe(false);
    expect(parse({ ...formInput([]), pages: [] }).success).toBe(false);
    expect(parse({ ...formInput([]), pages: [{ id: "p", sections: [] }] }).success).toBe(false);
  });

  it("rejects unknown properties, catching typos", () => {
    expect(messages(formInput([{ id: "a", type: "text", label: "A", visibelIf: "x" } as never]))).toEqual([
      'pages.0.sections.0.fields.0: Unrecognized key: "visibelIf"',
    ]);
    expect(parse({ ...formInput([]), owner: "me" }).success).toBe(false);
    expect(parse(formInput([], { settings: { spam: { recaptcha: true } } as never })).success).toBe(false);
  });

  it("rejects unknown field types", () => {
    expect(parse(formInput([{ id: "a", type: "mind_reading", label: "A" } as never])).success).toBe(false);
  });
});

describe("IDs", () => {
  const withId = (id: string) => parse(formInput([{ id, type: "text", label: "A" }]));

  it.each(["a", "first_name", "q1", "a".repeat(64)])("accepts %s", (id) => {
    expect(withId(id).success).toBe(true);
  });

  it.each(["", "First", "1st", "_private", "$x", "first-name", "first name", "é", "a".repeat(65)])("rejects %j", (id) => {
    expect(withId(id).success).toBe(false);
  });

  it.each(["and", "or", "not", "in", "true", "false", "null"])("rejects the keyword %s", (id) => {
    expect(messages(formInput([{ id, type: "text", label: "A" }]))[0]).toContain("reserved");
  });

  it("applies the same rules to page and section IDs", () => {
    expect(parse({ ...formInput([]), pages: [{ id: "Page1", sections: [{ id: "s", fields: [] }] }] }).success).toBe(false);
    expect(parse({ ...formInput([]), pages: [{ id: "p", sections: [{ id: "not", fields: [] }] }] }).success).toBe(false);
  });
});

describe("field types", () => {
  it("accepts every type", () => {
    const def = form([
      { id: "t", type: "text", label: "T", minLength: 1, maxLength: 10, pattern: "^[a-z]+$", patternMessage: "Lowercase only" },
      { id: "lt", type: "long_text", label: "LT", rows: 5 },
      { id: "n", type: "number", label: "N", min: 0, max: 10, step: 0.5, integer: false, prefix: "$" },
      { id: "e", type: "email", label: "E" },
      { id: "ph", type: "phone", label: "P", defaultCountry: "US" },
      { id: "d", type: "date", label: "D", min: "2000-01-01", max: "today()" },
      { id: "sc", type: "single_choice", label: "SC", options: [{ value: "a", label: "A" }], allowOther: true },
      { id: "mc", type: "multi_choice", label: "MC", options: [{ value: "a", label: "A" }], minSelected: 1, maxSelected: 1 },
      { id: "dd", type: "dropdown", label: "DD", options: [{ value: "IN", label: "Indiana" }], searchable: true },
      { id: "cb", type: "checkbox", label: "CB", checkedLabel: "I agree", required: true },
      { id: "f", type: "file", label: "F", accept: ["application/pdf", "image/*", ".heic"], maxSizeMb: 10, maxFiles: 3 },
      { id: "c", type: "calculated", label: "C", expr: "n * 2", format: "currency", currency: "USD", display: "shown" },
      { id: "txt", type: "content", body: "Hello" },
      { id: "g", type: "group", label: "G", minRows: 1, maxRows: 3, addLabel: "Add", rowLabel: "Row {{$index + 1}}", fields: [{ id: "g_a", type: "text", label: "A" }] },
      { id: "ti", type: "time", label: "TI", min: "09:00", max: "17:30" },
      { id: "ra", type: "rating", label: "RA" },
      { id: "rk", type: "ranking", label: "RK", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
      { id: "ad", type: "address", label: "AD" },
      { id: "si", type: "signature", label: "SI" },
      { id: "h", type: "hidden", label: "H", prefill: { param: "utm_source" } },
    ]);
    expect(def.pages[0]!.sections[0]!.fields.map((f) => f.type).sort()).toEqual([...FIELD_TYPES].sort());
  });

  it("doesn't allow a repeating group inside a repeating group (v1)", () => {
    const nested = { id: "g", type: "group", label: "G", fields: [{ id: "h", type: "group", label: "H", fields: [{ id: "x", type: "text", label: "X" }] }] };
    expect(parse(formInput([nested as never])).success).toBe(false);
  });

  it("requires at least one field in a group and one option in a choice field", () => {
    expect(parse(formInput([{ id: "g", type: "group", label: "G", fields: [] }])).success).toBe(false);
    expect(parse(formInput([{ id: "d", type: "dropdown", label: "D", options: [] }])).success).toBe(false);
  });

  it("validates option values", () => {
    const opt = (value: string) => parse(formInput([{ id: "d", type: "dropdown", label: "D", options: [{ value, label: "x" }] }])).success;
    expect(opt("IN")).toBe(true);
    expect(opt("v1.2-a_b")).toBe(true);
    expect(opt("_other")).toBe(false);
    expect(opt("has space")).toBe(false);
    expect(opt("")).toBe(false);
  });

  it("validates type-specific properties", () => {
    const ok = (field: object) => parse(formInput([field as never])).success;
    expect(ok({ id: "f", type: "file", label: "F", accept: ["pdf"] })).toBe(false);
    expect(ok({ id: "f", type: "file", label: "F", maxFiles: 0 })).toBe(false);
    expect(ok({ id: "f", type: "file", label: "F", maxSizeMb: 0 })).toBe(false);
    expect(ok({ id: "p", type: "phone", label: "P", defaultCountry: "usa" })).toBe(false);
    expect(ok({ id: "n", type: "number", label: "N", step: 0 })).toBe(false);
    expect(ok({ id: "t", type: "text", label: "T", maxLength: 1.5 })).toBe(false);
    expect(ok({ id: "c", type: "calculated", label: "C", expr: "" })).toBe(false);
    expect(ok({ id: "c", type: "calculated", label: "C", expr: "1", currency: "usd" })).toBe(false);
    expect(ok({ id: "t", type: "text", label: "T", visibleIf: "x".repeat(1001) })).toBe(false);
    expect(ok({ id: "t", type: "text", label: "" })).toBe(false);
    expect(ok({ id: "c", type: "content", body: "" })).toBe(false);
    expect(ok({ id: "t", type: "text", label: "T", prefill: { param: "e mail" } })).toBe(false);
    expect(ok({ id: "t", type: "text", label: "T", prefill: { user: "phone" } })).toBe(false);
    expect(ok({ id: "t", type: "text", label: "T", prefill: { param: "email", user: "email" } })).toBe(true);
    expect(ok({ id: "t", type: "text", label: "T", validations: [{ expr: "len(t) > 2", message: "Too short" }] })).toBe(true);
    expect(ok({ id: "t", type: "text", label: "T", validations: [{ expr: "len(t) > 2", message: "" }] })).toBe(false);
  });

  it("content fields can't be required", () => {
    expect(parse(formInput([{ id: "c", type: "content", body: "x", required: true } as never])).success).toBe(false);
  });
});

describe("settings and theme", () => {
  const ok = (extra: object) => parse(formInput([], extra)).success;

  it("validates time zones", () => {
    expect(ok({ settings: { timezone: "America/Indiana/Indianapolis" } })).toBe(true);
    expect(ok({ settings: { timezone: "Mars/Olympus" } })).toBe(false);
  });

  it("only allows http(s) redirect URLs", () => {
    expect(ok({ settings: { confirmation: { redirectUrl: "https://example.org/thanks" } } })).toBe(true);
    expect(ok({ settings: { confirmation: { redirectUrl: "javascript:alert(1)" } } })).toBe(false);
    expect(ok({ settings: { confirmation: { redirectUrl: "not a url" } } })).toBe(false);
  });

  it("only offers privacy-friendly captcha", () => {
    expect(ok({ settings: { spam: { captcha: "altcha" } } })).toBe(true);
    expect(ok({ settings: { spam: { captcha: "recaptcha" } } })).toBe(false);
  });

  it("validates retention, statuses and limits", () => {
    expect(ok({ settings: { retention: { deleteAfterDays: 90 } } })).toBe(true);
    expect(ok({ settings: { retention: { deleteAfterDays: 0 } } })).toBe(false);
    expect(ok({ settings: { docket: { statuses: ["new"] } } })).toBe(true);
    expect(ok({ settings: { docket: { statuses: [] } } })).toBe(false);
    expect(ok({ settings: { docket: { outcomes: [] } } })).toBe(false);
    expect(ok({ settings: { docket: { outcomes: ["Approved"] } } })).toBe(false);
    expect(ok({ settings: { docket: { statuses: ["new", "In Review"] } } })).toBe(false);
    expect(ok({ settings: { spam: { rateLimitPerHour: 0 } } })).toBe(false);
    expect(ok({ settings: { display: { mode: "one_at_a_time" } } })).toBe(true);
    expect(ok({ settings: { display: { mode: "slides" } } })).toBe(false);
  });

  it("validates theme tokens and rejects font URLs", () => {
    expect(ok({ theme: { colors: { primary: "#123abc" }, radius: "lg", font: "inter" } })).toBe(true);
    expect(ok({ theme: { colors: { primary: "red" } } })).toBe(false);
    expect(ok({ theme: { colors: { primary: "#fff" } } })).toBe(false);
    expect(ok({ theme: { font: "https://fonts.googleapis.com/css?family=Inter" } })).toBe(false);
    expect(ok({ theme: { radius: "xl" } })).toBe(false);
    expect(ok({ theme: { logo: { fileId: "fil_1", alt: "Acme" } } })).toBe(true);
  });
});

describe("response schemas", () => {
  it("validates file references", () => {
    expect(fileRefSchema.safeParse({ fileId: "fil_1", name: "a.pdf", size: 10, mimeType: "application/pdf" }).success).toBe(true);
    expect(fileRefSchema.safeParse({ fileId: "fil_1", name: "a.pdf", size: -1, mimeType: "application/pdf" }).success).toBe(false);
  });

  it("validates participants and meta", () => {
    expect(participantSchema.safeParse({ id: "prt_1", role: "respondent", userId: null, email: null, fieldScope: null }).success).toBe(true);
    expect(
      responseMetaSchema.safeParse({
        startedAt: "2026-12-11T15:02:11Z",
        submittedAt: null,
        lastSavedAt: "2026-12-11T15:02:11Z",
        lastPageId: null,
        prefilledFields: [],
        overLimit: false,
      }).success,
    ).toBe(true);
    expect(responseMetaSchema.safeParse({ startedAt: "yesterday" }).success).toBe(false);
  });
});

describe("helpers", () => {
  it("isIsoDate", () => {
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2023-02-29")).toBe(false);
    expect(isIsoDate("2023-04-31")).toBe(false);
    expect(isIsoDate("2023-00-01")).toBe(false);
    expect(isIsoDate("2023-01-00")).toBe(false);
    expect(isIsoDate("today()")).toBe(false);
  });

  it("storesValue and isChoiceField", () => {
    const def = form([
      { id: "c", type: "content", body: "x" },
      { id: "d", type: "dropdown", label: "D", options: [{ value: "a", label: "A" }] },
      { id: "t", type: "text", label: "T" },
    ]);
    const [c, d, t] = def.pages[0]!.sections[0]!.fields as [never, never, never];
    expect([storesValue(c), storesValue(d), storesValue(t)]).toEqual([false, true, true]);
    expect([isChoiceField(c), isChoiceField(d), isChoiceField(t)]).toEqual([false, true, false]);
  });
});
