/**
 * Response export. Columns are named by field ID, never by question text, so
 * a column means the same thing in every export even after wording changes.
 * Fields from every published version are included: newest version's order
 * first, then fields only older versions had.
 */
import type { Field, GroupField } from "../schema/fields";
import type { FormDefinition } from "../schema/form";
import { e164Key, otherTextKey } from "../schema/ids";
import { ADDRESS_PARTS, readAddress, type FileRef, type ResponseData, type Row, type Signature } from "../schema/response";
import { indexForm } from "../schema/structure";

export { csvField, toCsv } from "@platform/core";

export type ExportFormat = "csv" | "json";

/** A field that holds an answer: not a note, not a group (groups are spread into columns). */
const answerable = (f: Field) => f.type !== "content" && f.type !== "group";
const hasOther = (f: Field) => (f.type === "single_choice" || f.type === "multi_choice") && f.allowOther === true;

export interface AnswerColumns {
  /** Column headers for the answers, e.g. `name`, `pet_other`, `members.2.age`. */
  headers: string[];
  /** One response's answers, in header order. */
  cells(data: ResponseData): string[];
}

/**
 * The answer columns for a set of responses. A repeating group gets numbered
 * columns (`group.1.field`, `group.2.field`, …) up to the most rows any
 * exported response has.
 */
export function answerColumns(versionsNewestFirst: FormDefinition[], data: ResponseData[]): AnswerColumns {
  type Top = { kind: "field"; field: Field } | { kind: "group"; group: GroupField; fields: Field[] };
  const top: Top[] = [];
  const seen = new Set<string>();
  const groupOf = new Map<string, Extract<Top, { kind: "group" }>>();
  for (const def of versionsNewestFirst) {
    for (const [id, entry] of indexForm(def).fields) {
      const f = entry.field;
      if (f.type === "group") {
        if (!groupOf.has(id)) {
          const g = { kind: "group" as const, group: f, fields: [] as Field[] };
          groupOf.set(id, g);
          top.push(g);
        }
        continue;
      }
      if (!answerable(f)) continue;
      const key = entry.group ? `${entry.group.id}.${id}` : id;
      if (seen.has(key)) continue;
      seen.add(key);
      if (entry.group) {
        let g = groupOf.get(entry.group.id);
        if (!g) {
          g = { kind: "group", group: entry.group, fields: [] };
          groupOf.set(entry.group.id, g);
          top.push(g);
        }
        g.fields.push(f);
      } else top.push({ kind: "field", field: f });
    }
  }

  // An older form may have a question of its own by that name.
  const taken = new Set(versionsNewestFirst.flatMap((def) => [...indexForm(def).fields.keys()]));
  const rowsIn = (d: ResponseData, groupId: string) => (Array.isArray(d[groupId]) ? (d[groupId] as Row[]) : []);
  const headers: string[] = [];
  const getters: ((d: ResponseData) => string)[] = [];
  const add = (header: string, get: (d: ResponseData) => string) => {
    headers.push(header);
    getters.push(get);
  };
  /** One question's columns: an address has one for each part, so they can be sorted and posted to. */
  const addField = (header: string, f: Field, holder: (d: ResponseData) => Record<string, unknown> | undefined) => {
    if (f.type === "address") for (const p of ADDRESS_PARTS) add(`${header}.${p}`, (d) => readAddress(holder(d)?.[f.id])?.[p] ?? "");
    else add(header, (d) => cellText(holder(d)?.[f.id]));
    if (f.type === "phone" && !taken.has(e164Key(f.id))) add(e164Key(header), (d) => cellText(holder(d)?.[e164Key(f.id)]));
  };
  for (const t of top) {
    if (t.kind === "field") {
      const id = t.field.id;
      addField(id, t.field, (d) => d);
      if (hasOther(t.field)) add(otherTextKey(id), (d) => cellText(d[otherTextKey(id)]));
      continue;
    }
    const gid = t.group.id;
    const max = data.reduce((m, d) => Math.max(m, rowsIn(d, gid).length), 0);
    for (let i = 0; i < max; i++) {
      for (const f of t.fields) {
        const row = (d: ResponseData) => rowsIn(d, gid)[i] as Record<string, unknown> | undefined;
        addField(`${gid}.${i + 1}.${f.id}`, f, row);
        if (hasOther(f)) add(`${gid}.${i + 1}.${otherTextKey(f.id)}`, (d) => cellText(row(d)?.[otherTextKey(f.id)]));
      }
    }
  }
  return { headers, cells: (d) => getters.map((g) => g(d)) };
}

/** A stored answer as one cell: lists joined with "; ", files by name, signatures by the name typed, booleans as true/false. */
export function cellText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map((v) => (typeof v === "object" && v !== null ? (v as FileRef).name : String(v))).join("; ");
  if (typeof value === "object") return (value as Signature).name;
  return String(value);
}

/** `household-benefits-responses-2026-12-12.csv` */
export function exportFilename(slug: string, format: ExportFormat, now = new Date()): string {
  return `${slug}-responses-${now.toISOString().slice(0, 10)}.${format}`;
}
