import { checkExpression } from "../logic/analyze";
import type { Field } from "../schema/fields";
import { e164Key, otherTextKey } from "../schema/ids";
import type { FormIndex } from "../schema/structure";
import type { ResponseData, Row } from "../schema/response";
import type { PreparedForm } from "./evaluate";

/** A repeating group's rows, whatever is stored there. */
const rowsOf = (data: ResponseData, groupId: string) => (Array.isArray(data[groupId]) ? (data[groupId] as Row[]) : []);

/** The keys a question's answer is stored under: its own, what was typed for "Other", and a phone number's standard form. */
export const keysOf = (f: Field, { fields }: FormIndex) => ("allowOther" in f && f.allowOther ? [f.id, otherTextKey(f.id)] : f.type === "phone" && !fields.has(e164Key(f.id)) ? [f.id, e164Key(f.id)] : [f.id]);

/** The questions with an answer in any of these sets of answers, in the form's order. */
export function heldFields({ index }: PreparedForm, sets: readonly ResponseData[]): string[] {
  return [...index.fields.values()].flatMap(({ field, group }) => {
    const holders = group ? sets.flatMap((d) => rowsOf(d, group.id)) : sets;
    const held = field.type === "group" ? sets.some((d) => rowsOf(d, field.id).length) : holders.some((h) => keysOf(field, index).some((k) => h[k] !== undefined));
    return held ? [field.id] : [];
  });
}

/**
 * Everything that has to go for these answers to be gone: the questions inside a repeating
 * group, and every calculated value worked out from one of them, as that can say what it was.
 */
export function redactionReach({ index }: PreparedForm, ids: readonly string[]): Set<string> {
  const out = new Set(ids);
  for (const { field, group } of index.fields.values()) if (group && out.has(group.id)) out.add(field.id);
  for (let before = -1; before !== out.size; ) {
    before = out.size;
    for (const { field, group } of index.fields.values()) {
      if (field.type === "calculated" && [...checkExpression(field.expr, { group: group ?? null }, index).dependencies].some((d) => out.has(d))) out.add(field.id);
    }
  }
  return out;
}

/** The questions answered differently in two sets of answers, in the form's order. A repeating group counts as one. */
export function changedFields({ index }: PreparedForm, before: ResponseData, after: ResponseData): string[] {
  return [...index.fields.values()].flatMap(({ field, group }) => (!group && keysOf(field, index).some((k) => stable(before[k]) !== stable(after[k])) ? [field.id] : []));
}
/** As text that's the same whatever order the keys are in: the database sorts them. */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) => (typeof x === "object" && x !== null && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? "";

/** The answers without those of the given questions. A group's rows stay, unless the group itself is given. */
export function withoutAnswers({ index }: PreparedForm, data: ResponseData, ids: ReadonlySet<string>): ResponseData {
  const out = structuredClone(data);
  for (const { field, group } of index.fields.values()) {
    if (!ids.has(field.id)) continue;
    for (const holder of group ? rowsOf(out, group.id) : [out]) for (const k of keysOf(field, index)) delete holder[k];
  }
  return out;
}
