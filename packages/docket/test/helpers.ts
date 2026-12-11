import { formDefinitionSchema, type FormDefinition, type FormDefinitionInput } from "../src/schema";
import type { Environment } from "../src/logic";
import { evaluateSource, type Diagnostic, type Value } from "../src/logic";
import household from "../fixtures/household-benefits.form.json";

type FieldInput = FormDefinitionInput["pages"][number]["sections"][number]["fields"][number];

/** A one-page, one-section form input with the given fields. */
export function formInput(fields: FieldInput[], extra: Partial<FormDefinitionInput> = {}): FormDefinitionInput {
  return {
    schemaVersion: 1,
    title: "Test form",
    pages: [{ id: "p1", sections: [{ id: "s1", fields }] }],
    ...extra,
  };
}

/** Parsed (defaults applied) version of `formInput`. Throws if the shape is invalid. */
export function form(fields: FieldInput[], extra: Partial<FormDefinitionInput> = {}): FormDefinition {
  return formDefinitionSchema.parse(formInput(fields, extra));
}

export const householdInput = (): unknown => structuredClone(household);

/** Evaluates `src` against plain data, collecting diagnostics. */
export function run(src: string, data: Record<string, unknown> = {}, opts: Partial<Environment> = {}): { value: Value; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const value = evaluateSource(src, {
    lookup: (id) => data[id],
    today: "2026-12-11",
    report: (d) => diagnostics.push(d),
    ...opts,
  });
  return { value, diagnostics };
}

/** Evaluates and returns just the value. */
export const ev = (src: string, data: Record<string, unknown> = {}, opts: Partial<Environment> = {}): Value => run(src, data, opts).value;
