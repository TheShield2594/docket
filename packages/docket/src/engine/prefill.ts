import type { FormDefinition } from "../schema/form";
import { indexForm } from "../schema/structure";

/** Longer than any campaign name. What's over is cut off, as the respondent couldn't do anything about it. */
export const MAX_HIDDEN = 500;

/** A hidden field's value as it's stored: one line of text, or null if there's nothing to keep. */
export function hiddenValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, MAX_HIDDEN) || null;
}

/** Answers to start with, from the form's link: each hidden field's query parameter. The first counts if it's there twice. */
export function answersFromLink(def: FormDefinition, params: Readonly<Record<string, string | string[] | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { field } of indexForm(def).fields.values()) {
    if (field.type !== "hidden") continue;
    const name = field.prefill?.param ?? field.id;
    const given = Object.hasOwn(params, name) ? params[name] : undefined;
    const value = hiddenValue(Array.isArray(given) ? given[0] : given);
    if (value) out[field.id] = value;
  }
  return out;
}

/** Which of these answers came from the link rather than the person. */
export function prefilledFields(def: FormDefinition, data: Readonly<Record<string, unknown>>): string[] {
  return [...indexForm(def).fields.values()].flatMap(({ field }) => (field.type === "hidden" && data[field.id] !== undefined ? [field.id] : []));
}
