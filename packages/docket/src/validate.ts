import type { z } from "zod";
import { analyzeForm } from "./logic/analyze";
import { formDefinitionSchema, type FormDefinition } from "./schema/form";
import { checkStructure, indexForm, type FormIndex, type Issue } from "./schema/structure";

export type ValidationResult =
  | { ok: true; definition: FormDefinition; index: FormIndex; order: string[]; warnings: Issue[] }
  | { ok: false; errors: Issue[]; warnings: Issue[] };

/**
 * Full validation of a form definition, e.g. on save, import or publish:
 * shape (Zod), then structure (unique IDs, ranges), then logic (expressions,
 * references, cycles). Later stages only run when earlier ones pass, since
 * they rely on a well-formed definition.
 */
export function validateFormDefinition(input: unknown): ValidationResult {
  const parsed = formDefinitionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: zodIssues(parsed.error), warnings: [] };

  const definition = parsed.data;
  const structural = checkStructure(definition);
  const [wrong, noted] = [structural.filter((i) => i.severity !== "warning"), structural.filter((i) => i.severity === "warning")];
  if (wrong.length) return { ok: false, errors: wrong, warnings: noted };

  const index = indexForm(definition);
  const analysis = analyzeForm(definition, index);
  const errors = analysis.issues.filter((i) => i.severity !== "warning");
  const warnings = [...noted, ...analysis.issues.filter((i) => i.severity === "warning")];
  if (errors.length) return { ok: false, errors, warnings };
  return { ok: true, definition, index, order: analysis.order, warnings };
}

function zodIssues(error: z.ZodError): Issue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map((p) => (typeof p === "symbol" ? String(p) : p)),
    code: issue.code === "unrecognized_keys" ? "unknown_property" : `invalid_${issue.code}`.replace(/^invalid_invalid_/, "invalid_"),
    message: issue.message,
  }));
}
