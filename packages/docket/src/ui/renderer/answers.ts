import { ROW_ID_KEY } from "../../schema/ids";

/** Answers as the renderer holds them: keyed by field ID; group rows carry `_rowId`. */
export type Answers = Record<string, unknown>;
export type RowAnswers = Record<string, unknown> & { _rowId: string };

/** Where an answer lives: a top-level field, or a field in one row of a group. */
export interface Slot {
  key: string;
  group?: string;
  rowIndex?: number;
}

const blank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v === "") || (Array.isArray(v) && v.length === 0);

function put(target: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  const next = { ...target };
  if (blank(value)) delete next[key];
  else next[key] = value;
  return next;
}

export function rowsOf(answers: Answers, group: string): RowAnswers[] {
  const rows = answers[group];
  return Array.isArray(rows) ? (rows as RowAnswers[]) : [];
}

/** Reads one answer. */
export function getAnswer(answers: Answers, slot: Slot): unknown {
  if (slot.group === undefined) return answers[slot.key];
  return rowsOf(answers, slot.group)[slot.rowIndex ?? -1]?.[slot.key];
}

/** A copy of `answers` with one answer set. Blank values are removed, so unanswered stays absent. */
export function setAnswer(answers: Answers, slot: Slot, value: unknown): Answers {
  if (slot.group === undefined) return put(answers, slot.key, value);
  const rows = rowsOf(answers, slot.group);
  const i = slot.rowIndex ?? -1;
  if (!rows[i]) return answers;
  const next = rows.slice();
  next[i] = put(rows[i], slot.key, value) as RowAnswers;
  return { ...answers, [slot.group]: next };
}

/** A short random row ID, stable for the life of the row. */
export function newRowId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(6));
  return `r_${Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("")}`;
}

export function addRow(answers: Answers, group: string, rowId: string = newRowId()): Answers {
  return { ...answers, [group]: [...rowsOf(answers, group), { [ROW_ID_KEY]: rowId } as RowAnswers] };
}

export function removeRow(answers: Answers, group: string, rowIndex: number): Answers {
  const rows = rowsOf(answers, group).filter((_, i) => i !== rowIndex);
  return put(answers, group, rows);
}
