/**
 * Databases without the database: what a field can hold, how values turn into
 * other kinds, and how rows are filtered and sorted. Shared by server and browser.
 */
import { findMentions, mentionToken } from "./text/index";

export const FIELD_TYPES = ["text", "number", "date", "choice", "person", "checkbox", "link"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const FIELD_TYPE_LABEL: Record<FieldType, string> = { text: "Text", number: "Number", date: "Date", choice: "Choice", person: "Person", checkbox: "Checkbox", link: "Link to anything" };

export interface FieldOption {
  id: string;
  name: string;
}
export interface TableField {
  id: string;
  name: string;
  type: FieldType;
  /** What can be chosen, for `choice`. */
  options?: FieldOption[] | undefined;
}
/**
 * Text, a number, a `YYYY-MM-DD` day, an option's ID, a person's ID, true for a
 * ticked checkbox, or `kind:id` for a link. Empty values aren't stored.
 */
export type CellValue = string | number | boolean;
export type RowData = Record<string, CellValue>;

/** The column every row has: its name, which is what mentions and search show. */
export const NAME = "name";
export const TABLE_LIMITS = { rows: 5000, fields: 50, options: 200, views: 50, text: 5000, option: 80, csv: 5_000_000, page: 100 } as const;

export const OPS = { has: "contains", hasnt: "doesn't contain", is: "is", isnt: "isn't", less: "is less than", more: "is more than", before: "is before", after: "is after", empty: "is empty", filled: "isn't empty" } as const;
export type Op = keyof typeof OPS;
export const OPS_FOR: Record<FieldType, Op[]> = {
  text: ["has", "hasnt", "is", "empty", "filled"],
  number: ["is", "less", "more", "empty", "filled"],
  date: ["is", "before", "after", "empty", "filled"],
  choice: ["is", "isnt", "empty", "filled"],
  person: ["is", "isnt", "empty", "filled"],
  checkbox: ["filled", "empty"],
  link: ["filled", "empty"],
};
export const opLabel = (type: FieldType, op: Op): string => (type === "checkbox" ? (op === "filled" ? "is ticked" : "isn't ticked") : OPS[op]);
export const needsValue = (op: Op): boolean => op !== "empty" && op !== "filled";

export interface Filter {
  field: string;
  op: Op;
  /** For people, "me" is whoever is looking. */
  value?: string | undefined;
}
export interface ViewConfig {
  layout: "table" | "board";
  filters: Filter[];
  sort?: { field: string; desc: boolean } | undefined;
  /** The choice or person field that makes a board's columns. */
  groupBy?: string | undefined;
}
export const PLAIN_VIEW: ViewConfig = { layout: "table", filters: [] };

export const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const typeOf = (fields: TableField[], id: string): FieldType | undefined => (id === NAME ? "text" : fields.find((f) => f.id === id)?.type);
export const canGroup = (f: TableField | undefined): boolean => f?.type === "choice" || f?.type === "person";

/** A view without what no longer fits: fields that went, or changed type since. */
export function cleanView(v: ViewConfig, fields: TableField[]): ViewConfig {
  const groupBy = canGroup(fields.find((f) => f.id === v.groupBy)) ? v.groupBy : fields.find(canGroup)?.id;
  const filters = v.filters.filter((f) => {
    const type = typeOf(fields, f.field);
    if (!type || !OPS_FOR[type].includes(f.op)) return false;
    if (!needsValue(f.op)) return true;
    if (!f.value) return false;
    return type === "number" ? Number.isFinite(Number(f.value)) : type === "date" ? isDay(f.value) : true;
  });
  return { layout: v.layout === "board" && groupBy ? "board" : "table", filters: filters.slice(0, 20), ...(v.sort && typeOf(fields, v.sort.field) ? { sort: { field: v.sort.field, desc: !!v.sort.desc } } : {}), ...(groupBy ? { groupBy } : {}) };
}

export interface Named {
  name: string;
  data: RowData;
}
/** What's needed to show IDs as words. */
export interface Words {
  me: string;
  person(id: string): string;
  /** A link's title, if this person may see it. */
  link(pointer: string): string | undefined;
}

const read = (r: Named, field: string): CellValue | undefined => (field === NAME ? r.name || undefined : r.data[field]);

export function matches(r: Named, fields: TableField[], filters: Filter[], me: string): boolean {
  return filters.every((f) => {
    const v = read(r, f.field);
    const want = f.value ?? "";
    switch (f.op) {
      case "empty":
        return v === undefined;
      case "filled":
        return v !== undefined;
      case "has":
        return String(v ?? "").toLowerCase().includes(want.toLowerCase());
      case "hasnt":
        return !String(v ?? "").toLowerCase().includes(want.toLowerCase());
      case "less":
        return v !== undefined && (v as number) < Number(want);
      case "more":
        return v !== undefined && (v as number) > Number(want);
      case "before":
        return v !== undefined && (v as string) < want;
      case "after":
        return v !== undefined && (v as string) > want;
      default: {
        const type = typeOf(fields, f.field);
        const same = type === "number" ? v === Number(want) : type === "person" ? v === (want === "me" ? me : want) : type === "text" ? String(v ?? "").toLowerCase() === want.toLowerCase() : v === want;
        return f.op === "is" ? same : !same;
      }
    }
  });
}

/** Sorted copies of the rows. Empty cells come last either way, and ties keep their order. */
export function sorted<T extends Named>(rows: T[], fields: TableField[], sort: ViewConfig["sort"], words: Words): T[] {
  if (!sort) return rows;
  const field = fields.find((f) => f.id === sort.field);
  const key = (r: T): string | number | undefined => {
    const v = read(r, sort.field);
    if (v === undefined) return undefined;
    if (field?.type === "choice") return field.options!.findIndex((o) => o.id === v);
    if (field?.type === "person") return words.person(v as string);
    if (field?.type === "link") return words.link(v as string);
    return typeof v === "boolean" ? 0 : v;
  };
  const order = new Intl.Collator("en-GB", { numeric: true, sensitivity: "base" });
  const keyed = rows.map((r) => ({ r, k: key(r) }));
  const way = sort.desc ? -1 : 1;
  return keyed
    .sort((a, b) => {
      if (a.k === undefined || b.k === undefined) return Number(a.k === undefined) - Number(b.k === undefined);
      return way * (typeof a.k === "number" && typeof b.k === "number" ? a.k - b.k : order.compare(String(a.k), String(b.k)));
    })
    .map((x) => x.r);
}

/** A value as words, for lists, history and search. */
export function display(v: CellValue | undefined, field: Pick<TableField, "type" | "options">, words: Pick<Words, "person" | "link">): string {
  if (v === undefined) return "";
  switch (field.type) {
    case "choice":
      return field.options?.find((o) => o.id === v)?.name ?? "";
    case "person":
      return words.person(v as string);
    case "checkbox":
      return "Yes";
    case "link":
      return words.link(v as string) ?? GONE;
    default:
      return String(v);
  }
}

/** A link whose target was deleted, or that this person may not see. The two look the same on purpose. */
export const GONE = "Deleted, or you can't see it";

export const pointer = (v: string): { kind: string; id: string } => {
  const at = v.indexOf(":");
  return { kind: v.slice(0, at), id: v.slice(at + 1) };
};

/** A value as text that says exactly the same: people and links keep their ID. */
export function toText(v: CellValue, field: TableField, words: { person(id: string): string; label(pointer: string): string }): string {
  if (field.type === "person") return mentionToken({ label: words.person(v as string), kind: "user", id: v as string });
  if (field.type === "link") return mentionToken({ label: words.label(v as string), ...pointer(v as string) });
  return display(v, field, { person: words.person, link: () => undefined });
}

const YES = ["yes", "true", "x", "1", "y", "✓"];
const NO = ["no", "false", "0", "n", ""];

export interface Reader {
  people: { id: string; name: string; email: string }[];
  /** Finds an option by name, or adds one. Undefined when there's no room. */
  option(name: string): string | undefined;
}

/**
 * Reads text as a kind of value. `undefined` is "can't", and `null` is a real
 * "nothing", such as "no" for a checkbox.
 */
export function fromText(text: string, type: FieldType, r: Reader): CellValue | null | undefined {
  const t = text.trim();
  if (!t) return null;
  const token = findMentions(t)[0];
  const alone = token && mentionToken(token) === t ? token : undefined;
  switch (type) {
    case "text":
      return text.length <= TABLE_LIMITS.text ? text : undefined;
    case "number":
      return /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(t) && Number.isFinite(Number(t)) ? Number(t) : undefined;
    case "date":
      return isDay(t) ? t : undefined;
    case "checkbox":
      return YES.includes(t.toLowerCase()) ? true : NO.includes(t.toLowerCase()) ? null : undefined;
    case "choice":
      return r.option(t);
    case "person": {
      const found = alone?.kind === "user" ? r.people.filter((p) => p.id === alone.id) : r.people.filter((p) => [p.name, p.email, `${p.name} <${p.email}>`].some((x) => x.toLowerCase() === t.toLowerCase()));
      // Two people with one name: guessing would be worse than asking.
      return found.length === 1 ? found[0]!.id : undefined;
    }
    case "link": {
      if (alone) return `${alone.kind}:${alone.id}`;
      const m = /(?:^|\()([a-z]{2,16}:[A-Za-z0-9_]{1,64})\)?$/.exec(t);
      return m ? m[1] : undefined;
    }
  }
}
