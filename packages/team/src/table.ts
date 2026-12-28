/**
 * Databases without the database: what a field can hold, how values turn into
 * other kinds, and how rows are filtered and sorted. Shared by server and browser.
 */
import { findMentions, mentionToken } from "./text/index";

export const FIELD_TYPES = ["text", "number", "date", "choice", "choices", "person", "checkbox", "link", "files", "rows", "total", "formula"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const FIELD_TYPE_LABEL: Record<FieldType, string> = { text: "Text", number: "Number", date: "Date", choice: "Choice", choices: "Several choices", person: "Person", checkbox: "Checkbox", link: "Link to anything", files: "Files", rows: "Rows of a database", total: "Total of linked rows", formula: "Formula" };

/** What a worked-out field can give. */
export type Kind = "text" | "number" | "date" | "checkbox";

export const TOTALS = {
  count: "How many rows",
  sum: "Added up",
  average: "Average",
  min: "Smallest",
  max: "Largest",
  earliest: "Earliest",
  latest: "Latest",
  ticked: "How many are ticked",
  percent: "Percent ticked",
  list: "All of them, as text",
  filled: "How many aren't empty",
} as const;
export type Total = keyof typeof TOTALS;

export interface FieldOption {
  id: string;
  name: string;
}
export interface TableField {
  id: string;
  name: string;
  type: FieldType;
  /** What can be chosen, for `choice` and `choices`. */
  options?: FieldOption[] | undefined;
  /** For `rows`: where they are, and the field there that shows the same links from the other side. */
  relation?: { id: string; side: "a" | "b"; database: string; field: string } | undefined;
  /** For `formula`: with fields by ID, in square brackets. */
  formula?: string | undefined;
  /** For `total`: the field here with the linked rows, the field of theirs, and what to make of it. */
  total?: { via: string; of?: string | undefined; how: Total } | undefined;
  /** What a worked-out field gives. Found each time it's read, never stored, like `broken`. */
  result?: Kind | undefined;
  /** Why it can't be worked out. */
  broken?: string | undefined;
}
/**
 * Text, a number, a `YYYY-MM-DD` day, an option's ID, a person's ID, true for a
 * ticked checkbox, or `kind:id` for a link. Several options are a list of their
 * IDs, never an empty one, and files are a list of `file:id`. Empty values
 * aren't stored. Linked rows are a list of `row:id`, but aren't stored in the row:
 * they're kept once for both sides, and filled in when a row is read.
 */
export type CellValue = string | number | boolean | string[];
export type RowData = Record<string, CellValue>;
/** Kinds whose values point at things, which are looked up for whoever is looking. */
export const isPointing = (f: { type: FieldType }): boolean => f.type === "link" || f.type === "files" || f.type === "rows";
/** Kinds that nothing else can be turned into, or back from. */
export const isFixed = (t: FieldType): boolean => t === "files" || t === "rows" || isComputed(t);
/** Kinds nobody fills in: they're worked out from the rest when a row is read. */
export const isComputed = (t: FieldType): boolean => t === "total" || t === "formula";
/** How a field's values behave: a worked-out one like what it gives. */
export const kindOf = (f: Pick<TableField, "type" | "result">): FieldType => (isComputed(f.type) ? (f.result ?? "text") : f.type);
export const totalKind = (how: Total): Kind => (how === "earliest" || how === "latest" ? "date" : how === "list" ? "text" : "number");
/** What can be made of a field's values. */
export function totalsFor(f: Pick<TableField, "type" | "result">): Total[] {
  switch (kindOf(f)) {
    case "number":
      return ["sum", "average", "min", "max", "list", "filled"];
    case "date":
      return ["earliest", "latest", "list", "filled"];
    case "checkbox":
      return ["ticked", "percent"];
    case "text":
    case "choice":
    case "choices":
    case "person":
      return ["list", "filled"];
    default:
      return ["filled"];
  }
}
export const hasOptions = (f: { type: FieldType }): boolean => f.type === "choice" || f.type === "choices";
/** A value as a list, however many it can hold. */
export const each = (v: CellValue | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [String(v)]);
export const sameValue = (a: CellValue | undefined, b: CellValue | undefined): boolean => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));

/** The column every row has: its name, which is what mentions and search show. */
export const NAME = "name";
export const TABLE_LIMITS = {
  templates: 50, rows: 5000, fields: 50, options: 200, chosen: 50, files: 50, linked: 1000, views: 50, text: 5000, option: 80, csv: 5_000_000, page: 100 } as const;

export const OPS = { has: "contains", hasnt: "doesn't contain", is: "is", isnt: "isn't", less: "is less than", more: "is more than", before: "is before", after: "is after", empty: "is empty", filled: "isn't empty" } as const;
export type Op = keyof typeof OPS;
export const OPS_FOR: Record<FieldType, Op[]> = {
  text: ["has", "hasnt", "is", "empty", "filled"],
  number: ["is", "less", "more", "empty", "filled"],
  date: ["is", "before", "after", "empty", "filled"],
  choice: ["is", "isnt", "empty", "filled"],
  choices: ["has", "hasnt", "empty", "filled"],
  person: ["is", "isnt", "empty", "filled"],
  checkbox: ["filled", "empty"],
  link: ["filled", "empty"],
  files: ["filled", "empty"],
  rows: ["filled", "empty"],
  // These go by what they give.
  total: [],
  formula: [],
};
export const opLabel = (type: FieldType, op: Op): string => (type === "checkbox" ? (op === "filled" ? "is ticked" : "isn't ticked") : OPS[op]);
export const needsValue = (op: Op): boolean => op !== "empty" && op !== "filled";

export interface Filter {
  field: string;
  op: Op;
  /** For people, "me" is whoever is looking. */
  value?: string | undefined;
}
export const LAYOUTS = ["table", "board", "calendar", "timeline"] as const;
export type Layout = (typeof LAYOUTS)[number];
export interface ViewConfig {
  layout: Layout;
  filters: Filter[];
  sort?: { field: string; desc: boolean } | undefined;
  /** The choice or person field that makes a board's columns. */
  groupBy?: string | undefined;
  /** The date field that places rows in a calendar or on a timeline. */
  dateBy?: string | undefined;
  /** A second one, for the day they end. */
  endBy?: string | undefined;
}
export const PLAIN_VIEW: ViewConfig = { layout: "table", filters: [] };

export const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const typeOf = (fields: TableField[], id: string): FieldType | undefined => {
  if (id === NAME) return "text";
  const f = fields.find((x) => x.id === id);
  return f && !f.broken ? kindOf(f) : undefined;
};
export const canGroup = (f: TableField | undefined): boolean => f?.type === "choice" || f?.type === "person";

export const isDated = (l: Layout): boolean => l === "calendar" || l === "timeline";

/** A view without what no longer fits: fields that went, or changed type since. */
export function cleanView(v: ViewConfig, fields: TableField[]): ViewConfig {
  const groupBy = canGroup(fields.find((f) => f.id === v.groupBy)) ? v.groupBy : fields.find(canGroup)?.id;
  const isDate = (id: string | undefined) => fields.some((f) => f.id === id && f.type === "date");
  const dateBy = isDate(v.dateBy) ? v.dateBy : fields.find((f) => f.type === "date")?.id;
  const endBy = v.endBy !== dateBy && isDate(v.endBy) ? v.endBy : undefined;
  const fits = (l: Layout) => (l === "board" ? !!groupBy : isDated(l) ? !!dateBy : l === "table");
  const filters = v.filters.filter((f) => {
    const type = typeOf(fields, f.field);
    if (!type || !OPS_FOR[type].includes(f.op)) return false;
    if (!needsValue(f.op)) return true;
    if (!f.value) return false;
    return type === "number" ? Number.isFinite(Number(f.value)) : type === "date" ? isDay(f.value) : true;
  });
  return { layout: fits(v.layout) ? v.layout : "table", filters: filters.slice(0, 20), ...(v.sort && typeOf(fields, v.sort.field) ? { sort: { field: v.sort.field, desc: !!v.sort.desc } } : {}), ...(groupBy ? { groupBy } : {}), ...(dateBy ? { dateBy } : {}), ...(endBy ? { endBy } : {}) };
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

/** The first and last day of a row in a calendar or on a timeline. An end before the start is left out of it. */
export function daysIn(r: Pick<Named, "data">, v: Pick<ViewConfig, "dateBy" | "endBy">): { from: string; to: string } | null {
  const from = v.dateBy && (r.data[v.dateBy] as string | undefined);
  const to = v.endBy && (r.data[v.endBy] as string | undefined);
  if (from) return { from, to: to && to > from ? to : from };
  return to ? { from: to, to } : null;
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
        if (Array.isArray(v) || typeOf(fields, f.field) === "choices") return each(v).includes(want);
        return String(v ?? "").toLowerCase().includes(want.toLowerCase());
      case "hasnt":
        if (Array.isArray(v) || typeOf(fields, f.field) === "choices") return !each(v).includes(want);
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

const places = (v: CellValue, f: TableField) => each(v).map((id) => f.options!.findIndex((o) => o.id === id)).sort((a, b) => a - b);

/** Sorted copies of the rows. Empty cells come last either way, and ties keep their order. */
export function sorted<T extends Named>(rows: T[], fields: TableField[], sort: ViewConfig["sort"], words: Words): T[] {
  if (!sort) return rows;
  const field = fields.find((f) => f.id === sort.field);
  const key = (r: T): string | number | undefined => {
    const v = read(r, sort.field);
    if (v === undefined) return undefined;
    if (field?.type === "choice") return field.options!.findIndex((o) => o.id === v);
    // In the order the choices are in: first by the first one, then by the next.
    if (field?.type === "choices") return places(v, field).join(" ");
    if (field?.type === "person") return words.person(v as string);
    if (field && isPointing(field)) return words.link(each(v)[0]!);
    return typeof v === "boolean" ? 0 : (v as string | number);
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
export function display(v: CellValue | undefined, field: Pick<TableField, "type" | "options" | "result" | "total">, words: Pick<Words, "person" | "link">): string {
  if (v === undefined) return "";
  if (field.total?.how === "percent") return `${v as number}%`;
  switch (kindOf(field)) {
    case "choice":
      return field.options?.find((o) => o.id === v)?.name ?? "";
    case "choices":
      return each(v).flatMap((id) => field.options?.find((o) => o.id === id)?.name ?? []).join(", ");
    case "person":
      return words.person(v as string);
    case "checkbox":
      return "Yes";
    case "link":
      return words.link(v as string) ?? GONE;
    case "files":
    case "rows":
      return each(v).map((p) => words.link(p) ?? GONE).join(", ");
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

/** A name among others with commas between them, in quotes where it would read as something else. */
export const inList = (name: string): string => (/^["\s]|,|\s$/.test(name) ? `"${name.replaceAll('"', '""')}"` : name);

/** The names in a list like that. Undefined if a quote is never closed, or has more after it. */
export function fromList(text: string): string[] | undefined {
  const names: string[] = [];
  const next = /\s*(?:"((?:[^"]|"")*)"|([^",\s][^,]*)|)\s*(,|$)/y;
  for (let at = 0; ; at = next.lastIndex) {
    next.lastIndex = at;
    const m = next.exec(text);
    if (!m) return undefined;
    const name = m[1] !== undefined ? m[1].replaceAll('""', '"') : (m[2] ?? "").trim();
    if (name) names.push(name);
    if (!m[3]) return names;
  }
}

/** A value as text that says exactly the same: people and links keep their ID. */
export function toText(v: CellValue, field: TableField, words: { person(id: string): string; label(pointer: string): string }): string {
  if (field.type === "person") return mentionToken({ label: words.person(v as string), kind: "user", id: v as string });
  if (field.type === "link") return mentionToken({ label: words.label(v as string), ...pointer(v as string) });
  if (field.type === "choices") return each(v).map((id) => inList(field.options!.find((o) => o.id === id)?.name ?? "")).join(", ");
  return display(v, field, { person: words.person, link: () => undefined });
}

const YES = ["yes", "true", "x", "1", "y", "✓"];
const NO = ["no", "false", "0", "n", ""];

export interface Reader {
  people: { id: string; name: string; email: string }[];
  /** Finds an option by name, or adds one. Undefined when there's no room. */
  option(name: string): string | undefined;
  /** Finds a row of the database a field links to by its name, when only one has it. */
  row?(name: string): string | undefined;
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
    case "choices": {
      const names = fromList(t);
      if (!names || names.length > TABLE_LIMITS.chosen) return undefined;
      const ids: string[] = [];
      for (const n of names) {
        const id = r.option(n);
        if (id === undefined) return undefined;
        if (!ids.includes(id)) ids.push(id);
      }
      return ids.length ? ids : null;
    }
    case "person": {
      const found = alone?.kind === "user" ? r.people.filter((p) => p.id === alone.id) : r.people.filter((p) => [p.name, p.email, `${p.name} <${p.email}>`].some((x) => x.toLowerCase() === t.toLowerCase()));
      // Two people with one name: guessing would be worse than asking.
      return found.length === 1 ? found[0]!.id : undefined;
    }
    case "total":
    case "formula":
      return undefined;
    case "files":
    case "rows": {
      const kind = type === "files" ? "file" : "row";
      const found = fromList(t)?.map((x) => new RegExp(`(?:^|\\()(${kind}:[A-Za-z0-9_]{1,64})\\)?$`).exec(x)?.[1] ?? (kind === "row" ? r.row?.(x) : undefined));
      if (!found || found.includes(undefined) || found.length > (kind === "file" ? TABLE_LIMITS.files : TABLE_LIMITS.linked)) return undefined;
      return found.length ? ([...new Set(found)] as string[]) : null;
    }
    case "link": {
      if (alone) return `${alone.kind}:${alone.id}`;
      const m = /(?:^|\()([a-z]{2,16}:[A-Za-z0-9_]{1,64})\)?$/.exec(t);
      return m ? m[1] : undefined;
    }
  }
}
