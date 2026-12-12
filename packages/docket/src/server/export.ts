/**
 * Response export. Columns are named by field ID, never by question text, so
 * a column means the same thing in every export even after wording changes.
 * Fields from every published version are included: newest version's order
 * first, then fields only older versions had.
 */
import type { Field, GroupField } from "../schema/fields";
import type { FormDefinition } from "../schema/form";
import { otherTextKey } from "../schema/ids";
import type { FileRef, ResponseData, Row } from "../schema/response";
import { indexForm } from "../schema/structure";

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

  const rowsIn = (d: ResponseData, groupId: string) => (Array.isArray(d[groupId]) ? (d[groupId] as Row[]) : []);
  const headers: string[] = [];
  const getters: ((d: ResponseData) => string)[] = [];
  const add = (header: string, get: (d: ResponseData) => string) => {
    headers.push(header);
    getters.push(get);
  };
  for (const t of top) {
    if (t.kind === "field") {
      const id = t.field.id;
      add(id, (d) => cellText(d[id]));
      if (hasOther(t.field)) add(otherTextKey(id), (d) => cellText(d[otherTextKey(id)]));
      continue;
    }
    const gid = t.group.id;
    const max = data.reduce((m, d) => Math.max(m, rowsIn(d, gid).length), 0);
    for (let i = 0; i < max; i++) {
      for (const f of t.fields) {
        const row = (d: ResponseData) => rowsIn(d, gid)[i] as Record<string, unknown> | undefined;
        add(`${gid}.${i + 1}.${f.id}`, (d) => cellText(row(d)?.[f.id]));
        if (hasOther(f)) add(`${gid}.${i + 1}.${otherTextKey(f.id)}`, (d) => cellText(row(d)?.[otherTextKey(f.id)]));
      }
    }
  }
  return { headers, cells: (d) => getters.map((g) => g(d)) };
}

/** A stored answer as one cell: lists joined with "; ", files by name, booleans as true/false. */
export function cellText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map((v) => (typeof v === "object" && v !== null ? (v as FileRef).name : String(v))).join("; ");
  return String(value);
}

/**
 * One CSV field. Text that a spreadsheet would run as a formula (starting
 * with = + - @, tab or carriage return) gets a leading apostrophe, so a
 * respondent can't plant a formula in the owner's spreadsheet. Numbers are
 * left alone.
 */
export function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^[+-]?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) || safe !== safe.trim() ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** RFC 4180 CSV with CRLF line ends and a byte-order mark so spreadsheet apps read it as UTF-8. */
export function toCsv(rows: string[][]): string {
  return "﻿" + rows.map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
}

/** `household-benefits-responses-2026-12-12.csv` */
export function exportFilename(slug: string, format: ExportFormat, now = new Date()): string {
  return `${slug}-responses-${now.toISOString().slice(0, 10)}.${format}`;
}
