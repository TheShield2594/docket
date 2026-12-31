import type { AnswerError } from "../../engine/check";
import type { FormState, PreparedForm } from "../../engine/evaluate";
import type { Field } from "../../schema/fields";
import type { Page, Section } from "../../schema/form";
import { rowsOf, type Answers } from "./answers";

export type Mode = "scroll" | "steps" | "one";

/** What's on screen at once. */
export interface Step {
  /** Stays the same as answers show and hide other steps. */
  key: string;
  page: Page;
  /** In one-at-a-time mode, what's asked: one question, after any text or worked-out values before it. */
  fields?: Field[];
  section?: Section;
  /** The first of its section, so the section's own words go here. */
  opens?: boolean;
  /** One row of a repeating group. */
  row?: { group: string; rowIndex: number };
}

/** Never answered, so shown with the question after them. */
const SHOWN = new Set<Field["type"]>(["content", "calculated"]);
/** A step for text at the end of a page, with nothing left to ask. */
const isQuestion = (f: Field) => !SHOWN.has(f.type);
export const asks = (s: Step) => !s.fields || s.fields.some(isQuestion);

export function stepsOf(mode: Mode, { definition }: PreparedForm, state: FormState, answers: Answers): Step[] {
  const pages = definition.pages.filter((p) => state.pages[p.id]?.visible);
  if (mode === "steps") return pages.map((page) => ({ key: page.id, page }));
  if (mode === "scroll") return pages.slice(0, 1).map((page) => ({ key: "all", page }));
  return pages.flatMap((page) =>
    page.sections.flatMap((section) => {
      if (!state.sections[section.id]?.visible) return [];
      const steps: Step[] = [];
      let before: Field[] = [];
      for (const field of section.fields) {
        if (!state.fields[field.id]?.visible || field.type === "hidden" || (field.type === "calculated" && field.display === "hidden")) continue;
        before.push(field);
        if (!isQuestion(field)) continue;
        const rows = field.type === "group" ? rowsOf(answers, field.id) : [];
        if (rows.length) rows.forEach((r, rowIndex) => steps.push({ key: `${field.id}#${r._rowId}`, page, section, fields: rowIndex ? [field] : before, row: { group: field.id, rowIndex } }));
        else steps.push({ key: field.id, page, section, fields: before });
        before = [];
      }
      if (before.length) steps.push({ key: `after ${before[0]!.id}`, page, section, fields: before });
      if (steps[0]) steps[0].opens = true;
      return steps;
    }),
  );
}

/** Whether a problem is with something in this step. */
export function isIn(step: Step, e: AnswerError): boolean {
  if (!step.fields) return step.key === "all" || step.page.id === e.pageId;
  if (!step.row) return step.fields.some((f) => f.id === e.fieldId);
  // One with the group itself, such as too few rows, shows on every row.
  if (e.rowIndex === undefined) return step.fields.some((f) => f.id === e.fieldId);
  return e.key.startsWith(`${step.row.group}[${step.row.rowIndex}]`);
}
