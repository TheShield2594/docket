import type { FormState, PreparedForm, RowRef } from "../../engine/evaluate";
import type { Field, GroupField } from "../../schema/fields";
import { OTHER_OPTION_VALUE, otherTextKey } from "../../schema/ids";
import type { FileRef, Row } from "../../schema/response";
import { formatCalculated } from "./format";

const NOT_ANSWERED = "Not answered";

/** One answer as people read it: option labels instead of stored values, file names, Yes/No. */
export function answerText(field: Field, holder: Record<string, unknown>): string {
  const value = holder[field.id];
  if (value === undefined || value === null || value === "") return NOT_ANSWERED;
  const optionLabel = (v: unknown) => {
    if (v === OTHER_OPTION_VALUE) {
      const other = holder[otherTextKey(field.id)];
      return typeof other === "string" && other ? `Other: ${other}` : "Other";
    }
    const options = "options" in field ? field.options : [];
    return options.find((o) => o.value === v)?.label ?? String(v);
  };
  switch (field.type) {
    case "single_choice":
    case "dropdown":
      return optionLabel(value);
    case "multi_choice":
      return Array.isArray(value) && value.length ? value.map(optionLabel).join(", ") : NOT_ANSWERED;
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
const listed = (f: Field) => f.type !== "content" && f.type !== "group" && !(f.type === "calculated" && f.display === "hidden");

export type ReceiptItem = { id: string; label: string; text: string } | { id: string; label: string; rows: { id: string; name: string; items: ReceiptItem[] }[] };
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
  });
  const group = (g: GroupField): ReceiptItem => ({
    id: g.id,
    label: state.render(g.label),
    rows: ((state.data[g.id] ?? []) as Row[]).map((row, rowIndex) => {
      const at = { group: g.id, rowIndex };
      return {
        id: row._rowId,
        name: g.rowLabel ? state.render(g.rowLabel, at) : `${g.label} ${rowIndex + 1}`,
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

/** What a group with no rows says. */
export const NO_ROWS = NOT_ANSWERED;
