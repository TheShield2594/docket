/**
 * Forms that several people fill in, one after another. Each is sent only their own
 * part of the form, and the server takes only their own answers.
 */
import { analyzeForm, checkExpression, expressionSites } from "../logic/analyze";
import type { FormDefinition, Person } from "../schema/form";
import { isLocked, type Field } from "../schema/fields";
import type { ResponseData } from "../schema/response";
import type { FormIndex } from "../schema/structure";
import type { PreparedForm } from "./evaluate";
import { keysOf } from "./redact";

/** Who fills in the form, in order. Empty when one person does. Forms from before there could be several don't say. */
export const peopleOf = (def: FormDefinition): readonly Person[] => def.settings.participants ?? [];

/** The top-level questions in someone's sections. */
export const questionsOf = ({ index }: Pick<PreparedForm, "index">, person: Person): string[] =>
  [...index.fields.values()].flatMap(({ field, group, section }) => (!group && person.sections.includes(section.id) && field.type !== "content" ? [field.id] : []));

const keys = (index: FormIndex, wanted: (f: Field, sectionId: string) => boolean): Set<string> =>
  new Set([...index.fields.values()].flatMap(({ field, group, section }) => (!group && wanted(field, section.id) ? keysOf(field, index) : [])));
/** Filled in by the link the form was opened with, wherever they are in it. */
const fromLink = (f: Field) => f.type === "hidden" || isLocked(f);

/** The answers someone gives, and what's worked out in their part. With `first`, also what only their link can say. */
export function ownAnswers({ index }: PreparedForm, person: Person, answers: Readonly<Record<string, unknown>>, { first }: { first: boolean }): ResponseData {
  const mine = keys(index, (f, section) => (fromLink(f) ? first : person.sections.includes(section)));
  return Object.fromEntries(Object.entries(answers).filter(([k]) => mine.has(k))) as ResponseData;
}

/** Whether there's an answer among these to a question that is someone else's. */
export function hasOthers({ index }: PreparedForm, person: Person, answers: unknown): boolean {
  const others = keys(index, (f, section) => !fromLink(f) && !person.sections.includes(section));
  return typeof answers === "object" && answers !== null && Object.keys(answers).some((k) => others.has(k));
}

/** One person's part of a form, to send to their browser. */
export interface Part {
  /** Their sections, and the bare questions from others' that theirs use, for their answers. */
  definition: FormDefinition;
  order: string[];
  /** The sections to show them. */
  fills: string[];
  /** The earlier answers their own questions use, in logic or in words, and no others. */
  answers: ResponseData;
}

export function partFor({ definition: def, index, order }: PreparedForm, person: Person, data: ResponseData): Part {
  const pages = def.pages.map((p) => ({ ...p, sections: p.sections.filter((s) => person.sections.includes(s.id)) })).filter((p) => p.sections.length);
  const { dependencies } = analyzeForm(def, index);
  const used = new Set<string>();
  const use = (id: string): void => {
    if (used.has(id)) return;
    used.add(id);
    const { field, group } = index.fields.get(id)!;
    if (group) use(group.id);
    // A group's rows go as they are.
    if (field.type === "group") field.fields.forEach((f) => use(f.id));
    dependencies.get(id)?.forEach(use);
  };
  for (const site of expressionSites({ ...def, pages })) {
    if (site.path[0] === "pages") checkExpression(site.source, site.scope, index).dependencies.forEach(use);
  }
  // What's theirs and is set already: hidden fields, and what a signed link fixed.
  const mine = keys(index, (_, section) => person.sections.includes(section));
  const needed = keys(index, (f) => used.has(f.id));

  const bare = <F extends Field>(f: F): F => ({ ...f, label: f.id, ...("description" in f ? { description: undefined } : {}), ...("requiredIf" in f || "validations" in f ? { requiredIf: undefined, validations: undefined } : {}), ...(f.type === "group" ? { rowLabel: undefined, minRows: undefined, fields: f.fields.map(bare) } : {}) }) as F;
  const definition: FormDefinition = {
    ...def,
    settings: { ...def.settings, participants: [] },
    pages: def.pages
      .map((p) => ({
        ...p,
        sections: p.sections.flatMap((s) => {
          if (person.sections.includes(s.id)) return [s];
          const fields = s.fields.filter((f) => used.has(f.id)).map(bare);
          return fields.length ? [{ id: s.id, visibleIf: s.visibleIf, fields }] : [];
        }),
      }))
      .filter((p) => p.sections.length)
      .map((p) => (p.sections.some((s) => person.sections.includes(s.id)) ? p : { ...p, title: undefined })),
  };
  const kept = new Set(definition.pages.flatMap((p) => p.sections.flatMap((s) => s.fields.flatMap((f) => (f.type === "group" ? [f.id, ...f.fields.map((c) => c.id)] : [f.id])))));
  return {
    definition,
    order: order.filter((id) => kept.has(id)),
    fills: [...person.sections],
    answers: Object.fromEntries(Object.entries(data).filter(([k]) => mine.has(k) || needed.has(k))) as ResponseData,
  };
}
