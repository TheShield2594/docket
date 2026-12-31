import type { FormState, PreparedForm, RowRef } from "../../engine/evaluate";
import { addressText, optionText, pipedText } from "../../engine/text";
import { isLocked, ratingScale, type Field, type GroupField } from "../../schema/fields";
import { readSignature, type FileRef, type Row } from "../../schema/response";
import { formatCalculated } from "./format";

const NOT_ANSWERED = "Not answered";

/** One answer as people read it: option labels instead of stored values, file names, Yes/No. */
export function answerText(field: Field, holder: Record<string, unknown>): string {
  const value = holder[field.id];
  if (value === undefined || value === null || value === "") return NOT_ANSWERED;
  const optionLabel = (v: unknown) => optionText(field, v, holder);
  switch (field.type) {
    case "single_choice":
    case "dropdown":
      return optionLabel(value);
    case "multi_choice":
      return Array.isArray(value) && value.length ? value.map(optionLabel).join(", ") : NOT_ANSWERED;
    case "ranking":
      return Array.isArray(value) && value.length ? value.map((v, i) => `${i + 1}. ${optionLabel(v)}`).join("\n") : NOT_ANSWERED;
    case "rating":
      return `${String(value)} out of ${ratingScale(field).max}`;
    case "address":
      return addressText(value) || NOT_ANSWERED;
    case "time":
    case "signature":
      return pipedText(field, holder) || NOT_ANSWERED;
    case "checkbox":
      return value === true ? (field.checkedLabel ?? "Yes") : "No";
    case "file":
      return Array.isArray(value) && value.length ? (value as FileRef[]).map((f) => f.name).join(", ") : NOT_ANSWERED;
    case "calculated":
      return formatCalculated(field, value);
    case "number": {
      const n = typeof value === "number" ? new Intl.NumberFormat("en").format(value) : String(value);
      return `${field.prefix ?? ""}${n}${field.suffix ? ` ${field.suffix}` : ""}`;
    }
    case "date": {
      const d = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
      return d && !Number.isNaN(d.getTime()) ? new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" }).format(d) : String(value);
    }
    default:
      return Array.isArray(value) ? value.join(", ") : String(value);
  }
}

/** Fields that belong on a receipt: everything answerable, and calculated values that are shown. */
const listed = (f: Field) => f.type !== "content" && f.type !== "group" && f.type !== "hidden" && !(f.type === "calculated" && f.display === "hidden");

export type ReceiptItem = { id: string; label: string; text: string; /** A signature's drawing, as an SVG path. */ drawing?: string; /** Where it came from, for the team. */ note?: string; /** The answer was taken out for good. */ redacted?: boolean } | { id: string; label: string; rows: { id: string; name: string; items: ReceiptItem[] }[] };
export interface ReceiptSection {
  id: string;
  title: string | null;
  items: ReceiptItem[];
}

/**
 * The answers as sent, in order. Uses the evaluated state, so hidden questions
 * are left out just as they are when saved. Both the confirmation page and the
 * emailed receipt are made from this.
 */
export function receiptSections({ definition }: PreparedForm, state: FormState): ReceiptSection[] {
  const answer = (field: Field, holder: Record<string, unknown>, at?: RowRef): ReceiptItem => ({
    id: field.id,
    label: "label" in field && field.label ? state.render(field.label, at) : field.id,
    text: answerText(field, holder),
    ...(field.type === "signature" && readSignature(holder[field.id])?.drawing ? { drawing: readSignature(holder[field.id])!.drawing! } : {}),
  });
  const group = (g: GroupField): ReceiptItem => ({
    id: g.id,
    label: state.render(g.label),
    rows: ((state.data[g.id] ?? []) as Row[]).map((row, rowIndex) => {
      const at = { group: g.id, rowIndex };
      return {
        id: row._rowId,
        name: (g.rowLabel && state.render(g.rowLabel, at).trim()) || `${g.label} ${rowIndex + 1}`,
        items: g.fields.filter((f) => listed(f) && state.rows[g.id]?.[rowIndex]?.fields[f.id]?.visible).map((f) => answer(f, row, at)),
      };
    }),
  });
  return definition.pages
    .filter((p) => state.pages[p.id]?.visible)
    .flatMap((p) => p.sections.filter((s) => state.sections[s.id]?.visible))
    .map((s) => ({
      id: s.id,
      title: s.title ? state.render(s.title) : null,
      items: s.fields.filter((f) => state.fields[f.id]?.visible && (f.type === "group" || listed(f))).map((f) => (f.type === "group" ? group(f) : answer(f, state.data))),
    }))
    .filter((s) => s.items.length > 0);
}

/** What the form kept that the respondent wasn't shown: hidden fields, and calculated values only the team sees. */
export function teamItems({ index }: PreparedForm, state: FormState, redacted: readonly string[] = []): ReceiptItem[] {
  return [...index.fields.values()].flatMap(({ field, group }) =>
    !group && (field.type === "hidden" || (field.type === "calculated" && field.display === "hidden")) && (state.data[field.id] !== undefined || redacted.includes(field.id))
      ? [{ id: field.id, label: state.render(field.label), text: answerText(field, state.data) }]
      : [],
  );
}

/** What the team is told about an answer the respondent didn't type. */
export function originNote({ index }: PreparedForm, id: string, prefilled: readonly string[]): string | undefined {
  const field = index.fields.get(id)?.field;
  if (!field || !prefilled.includes(id)) return undefined;
  return isLocked(field) ? "From a signed link" : field.type === "hidden" ? undefined : "Prefilled";
}

/** The same items with "Redacted" for the questions given, in groups too. */
export function markRedacted(items: ReceiptItem[], ids: readonly string[]): ReceiptItem[] {
  return items.map((i) => {
    if (ids.includes(i.id)) return { id: i.id, label: i.label, text: "Redacted", redacted: true };
    return "rows" in i ? { ...i, rows: i.rows.map((r) => ({ ...r, items: markRedacted(r.items, ids) })) } : i;
  });
}

export interface ChangedAnswer {
  id: string;
  label: string;
  before: string;
  after: string;
}
/** What differs between two sets of answers, side by side, as people read them. Rows of a group are matched by who they are, not where. */
export function changedAnswers(prepared: PreparedForm, before: FormState, after: FormState): ChangedAnswer[] {
  const all = (state: FormState) => {
    const out = new Map<string, { id: string; label: string; text: string }>();
    const add = (items: ReceiptItem[], at: string, of: string) => {
      for (const i of items) {
        if ("text" in i) out.set(`${at}${i.id}`, { id: i.id, label: of ? `${of}: ${i.label}` : i.label, text: i.drawing ? `${i.text} (drawn)` : i.text });
        else for (const r of i.rows) add(r.items, `${at}${i.id}/${r.id}/`, r.name);
      }
    };
    add([...receiptSections(prepared, state).flatMap((s) => s.items), ...teamItems(prepared, state)], "", "");
    return out;
  };
  const [was, is] = [all(before), all(after)];
  return [...new Set([...is.keys(), ...was.keys()])].flatMap((key) => {
    const [a, b] = [was.get(key), is.get(key)];
    const [from, to] = [a?.text ?? NOT_ANSWERED, b?.text ?? NOT_ANSWERED];
    return from === to ? [] : [{ id: (b ?? a)!.id, label: (b ?? a)!.label, before: from, after: to }];
  });
}

/** What a group with no rows says. */
export const NO_ROWS = NOT_ANSWERED;
