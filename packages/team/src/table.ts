/**
 * Databases without the database: what a field can hold, how values turn into
 * other kinds, and how rows are filtered and sorted. Shared by server and browser.
 */
import { findMentions, mentionToken } from "./text/index";

export const FIELD_TYPES = ["text", "number", "date", "choice", "choices", "person", "checkbox", "url", "email", "phone", "rating", "duration", "link", "files", "rows", "lookup", "total", "formula", "serial", "created", "creator", "edited", "editor"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const FIELD_TYPE_LABEL: Record<FieldType, string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  choice: "Choice",
  choices: "Several choices",
  person: "Person",
  checkbox: "Checkbox",
  url: "Web address",
  email: "Email address",
  phone: "Phone number",
  rating: "Rating",
  duration: "Length of time",
  link: "Link to anything",
  files: "Files",
  rows: "Rows of a database",
  lookup: "Values from linked rows",
  total: "Total of linked rows",
  formula: "Formula",
  serial: "Row number",
  created: "When it was added",
  creator: "Who added it",
  edited: "When it was last changed",
  editor: "Who last changed it",
};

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
  /** What it's for, in the team's words. */
  description?: string | undefined;
  /** For numbers: "percent", or a currency's code. It changes how they're shown, never what they are. */
  format?: string | undefined;
  /** For `lookup`: the field here with the linked rows, and the field of theirs to show. */
  lookup?: { via: string; of: string } | undefined;
  /** For `lookup`: that field of theirs. Found each time it's read, never stored, like `result`. */
  source?: TableField | undefined;
  /** What a worked-out field gives. Found each time it's read, never stored, like `broken`. */
  result?: Kind | undefined;
  /** Why it can't be worked out. */
  broken?: string | undefined;
  /** For `rows` in a private database: whoever is looking may only read those, or can't see them at all. Never stored. */
  closed?: "read" | "hidden" | undefined;
}
/**
 * Text, a number, a `YYYY-MM-DD` day, an option's ID, a person's ID, true for a
 * ticked checkbox, or `kind:id` for a link. Several options are a list of their
 * IDs, never an empty one, and files are a list of `file:id`. Empty values
 * aren't stored. Linked rows are a list of `row:id`, but aren't stored in the row:
 * they're kept once for both sides, and filled in when a row is read. A length of
 * time is in minutes. A lookup is a list too, with every value as text: `sayAs` reads one.
 */
export type CellValue = string | number | boolean | string[];
export type RowData = Record<string, CellValue>;
/** What a new row can start with. Its values always fit the fields, like a row's. */
export interface RowTemplate {
  id: string;
  name: string;
  /** The new row's name. */
  title: string;
  data: RowData;
}
/** Kinds whose values point at things, which are looked up for whoever is looking. */
export const isPointing = (f: Pick<TableField, "type" | "source">): boolean => f.type === "link" || f.type === "files" || f.type === "rows" || (f.type === "lookup" && !!f.source && isPointing(f.source));
/** Kinds that nothing else can be turned into, or back from. */
export const isFixed = (t: FieldType): boolean => t === "files" || t === "rows" || isComputed(t);
const COMPUTED: readonly FieldType[] = ["total", "formula", "lookup", "serial", "created", "creator", "edited", "editor"];
/** Kinds nobody fills in: they're worked out from the rest when a row is read. */
export const isComputed = (t: FieldType): boolean => COMPUTED.includes(t);
const LIKE: Partial<Record<FieldType, FieldType>> = { url: "text", email: "text", phone: "text", rating: "number", duration: "number", serial: "number", created: "date", edited: "date", creator: "person", editor: "person" };
/** How a field's values behave: a worked-out one like what it gives, and a rating like a number. */
export const kindOf = (f: Pick<TableField, "type" | "result">): FieldType => (f.type === "total" || f.type === "formula" ? (f.result ?? "text") : (LIKE[f.type] ?? f.type));
/** The field whose values these really are: another database's for a lookup, and otherwise itself. */
export const sourceOf = <F extends Pick<TableField, "type" | "source">>(f: F): F | TableField => (f.type === "lookup" && f.source ? f.source : f);
/** One of a lookup's values, as the field it comes from has it. */
export function sayAs(v: string, source: Pick<TableField, "type" | "result">): CellValue {
  const kind = kindOf(source);
  return kind === "number" ? Number(v) : kind === "checkbox" ? true : kind === "choices" || kind === "files" || kind === "rows" ? [v] : v;
}

export const CURRENCIES = ["AUD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EUR", "GBP", "HKD", "HUF", "INR", "JPY", "KRW", "MXN", "NOK", "NZD", "PLN", "SEK", "SGD", "TRY", "USD", "ZAR"] as const;
export const isFormat = (v: unknown): v is string => v === "percent" || (CURRENCIES as readonly unknown[]).includes(v);
/** Kinds that can be shown as money or a percentage. */
export const canFormat = (f: Pick<TableField, "type" | "result">): boolean => f.type === "number" || (f.type === "formula" && kindOf(f) === "number");
const money = new Map<string, Intl.NumberFormat>();
export function sayNumber(n: number, format?: string): string {
  if (format === "percent") return `${n}%`;
  if (!isFormat(format)) return String(n);
  if (!money.has(format)) money.set(format, new Intl.NumberFormat("en-GB", { style: "currency", currency: format }));
  return money.get(format)!.format(n);
}
export const RATING = 5;
/** Minutes as "1h 30m". */
export const sayDuration = (min: number): string => [min >= 60 ? `${Math.floor(min / 60)}h` : "", min % 60 || min < 60 ? `${min % 60}m` : ""].filter(Boolean).join(" ");
/** Minutes from "1h 30m", "45 min", "1:30" or a plain number of minutes. */
export function readDuration(text: string): number | undefined {
  const t = text.trim().toLowerCase();
  const m = /^(\d{1,7}):([0-5]\d)$/.exec(t) ?? /^(\d{1,7}) ?(?:h|hr|hrs|hours?)(?: ?(\d{1,2}) ?(?:m|mins?|minutes?)?)?$/.exec(t);
  if (m) return fits(Number(m[1]) * 60 + Number(m[2] ?? 0), "duration");
  const min = /^(\d{1,8}) ?(?:m|mins?|minutes?)?$/.exec(t);
  return min ? fits(Number(min[1]), "duration") : undefined;
}
/** The number itself, if a rating or a length of time can be that. */
const fits = (n: number, type: "rating" | "duration"): number | undefined => (Number.isInteger(n) && (type === "rating" ? n >= 1 && n <= RATING : n >= 0 && n <= TABLE_LIMITS.minutes) ? n : undefined);
/** A number as another kind that holds numbers, or undefined if it can't be one. */
export const sameNumber = (v: CellValue | undefined, to: FieldType): number | undefined => (typeof v !== "number" ? undefined : to === "number" ? v : to === "rating" || to === "duration" ? fits(v, to) : undefined);
/** Kinds that hold a plain number, which stays the same number in each. */
export const isNumeric = (t: FieldType): boolean => t === "number" || t === "rating" || t === "duration";

/** Only addresses a browser opens as a page. Anything else, such as `javascript:`, isn't one. */
export function readUrl(text: string): string | undefined {
  const t = text.trim();
  const full = /^https?:\/\//i.test(t) ? t : /^[^\s/:@]+\.[^\s/:@.]{2,}(?::\d+)?(?:[/?#]\S*)?$/.test(t) ? `https://${t}` : undefined;
  return full && full.length <= 2000 && !/\s/.test(full) && URL.canParse(full) ? full : undefined;
}
const EMAIL = /^[^\s@<>",;:()]+@[^\s@<>",;:()]+\.[^\s@<>",;:().]+$/;
const PHONE = /^\+?[\d\s().\-/]+(?:(?:x|ext\.?)\s?\d{1,6})?$/i;
/** What to open for a web or email address or a phone number, or undefined if it isn't one. */
export function hrefOf(type: FieldType, v: string): string | undefined {
  if (type === "url") return /^https?:\/\//i.test(v) ? readUrl(v) : undefined;
  if (type === "email") return EMAIL.test(v) ? `mailto:${encodeURIComponent(v).replace("%40", "@")}` : undefined;
  if (type === "phone") return PHONE.test(v) ? `tel:${v.replace(/(?:x|ext).*$/i, "").replace(/[^\d+]/g, "")}` : undefined;
  return undefined;
}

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
export const TABLE_LIMITS = { rows: 5000, fields: 50, options: 200, chosen: 50, files: 50, linked: 1000, views: 50, text: 5000, option: 80, csv: 5_000_000, page: 100, filters: 50, nested: 3, sorts: 5, description: 500, templates: 50, minutes: 60_000_000, pasted: 5000, closed: 100 } as const;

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
  // These go by what they're like: see `opsFor`.
  url: [],
  email: [],
  phone: [],
  rating: [],
  duration: [],
  serial: [],
  created: [],
  creator: [],
  edited: [],
  editor: [],
  lookup: [],
  total: [],
  formula: [],
};
/** What a field is filtered as. A lookup goes by the field its values come from. */
export const filterKind = (f: Pick<TableField, "type" | "result" | "source">): FieldType => kindOf(sourceOf(f));
export const opsFor = (f: Pick<TableField, "type" | "result" | "source">): Op[] => OPS_FOR[filterKind(f)];
export const opLabel = (type: FieldType, op: Op): string => (type === "checkbox" ? (op === "filled" ? "is ticked" : "isn't ticked") : OPS[op]);
export const needsValue = (op: Op): boolean => op !== "empty" && op !== "filled";

export interface Filter {
  field: string;
  op: Op;
  /** For people, "me" is whoever is looking. */
  value?: string | undefined;
}
/** Several conditions as one: all of them have to be so, or any. */
export interface FilterGroup {
  any: boolean;
  of: FilterNode[];
}
export type FilterNode = Filter | FilterGroup;
export const isGroup = (n: FilterNode): n is FilterGroup => Array.isArray((n as FilterGroup).of);
export interface Sort {
  field: string;
  desc: boolean;
}
export const LAYOUTS = ["table", "board", "gallery", "calendar", "timeline"] as const;
export type Layout = (typeof LAYOUTS)[number];
/** How a view shows one field. `NAME` only has a width: it's always there, and always first. */
export interface Column {
  id: string;
  hidden?: boolean | undefined;
  /** In a table, in pixels. */
  width?: number | undefined;
}
export const PERIODS = { day: "Day", week: "Week", month: "Month" } as const;
export type Period = keyof typeof PERIODS;
export const GROUP_ORDERS = { up: "First to last", down: "Last to first", most: "Most rows first", fewest: "Fewest rows first" } as const;
export type GroupOrder = keyof typeof GROUP_ORDERS;
/** How a table's rows are put together. */
export interface Grouping {
  field: string;
  /** For dates: what goes together. A month unless given. */
  per?: Period | undefined;
  /** "up" unless given. Rows with nothing in the field come last either way. */
  order?: GroupOrder | undefined;
  hideEmpty?: boolean | undefined;
  /** The keys of those that are folded away. */
  closed?: string[] | undefined;
  /** What to make of a field's values in each group, by its ID. */
  totals?: Record<string, Total> | undefined;
}
export const COVER_SIZES = { small: "Small", medium: "Medium", large: "Large" } as const;
export type CoverSize = keyof typeof COVER_SIZES;
export interface ViewConfig {
  layout: Layout;
  filters: FilterNode[];
  /** Whether a row needs to match only one of `filters`, not all. */
  any?: boolean | undefined;
  /** By the first, then by the next where that's the same. */
  sorts: Sort[];
  /** The choice or person field that makes a board's columns. */
  groupBy?: string | undefined;
  /** The date field that places rows in a calendar or on a timeline. */
  dateBy?: string | undefined;
  /** A second one, for the day they end. */
  endBy?: string | undefined;
  /** The fields in this view's order. Without it, all of them as the database has them. Ones that aren't in it come after the rest. */
  columns?: Column[] | undefined;
  /** Whether fields that aren't in `columns`, as they were added since, stay hidden. */
  hideNew?: boolean | undefined;
  /** Whether a table's names stay in sight while the rest scrolls. */
  freeze?: boolean | undefined;
  /** Puts a table's rows in groups. Apart from `groupBy`, which every view has had since before tables could do this. */
  group?: Grouping | undefined;
  /** The field with a gallery's pictures: files, or the address of an image. */
  cover?: string | undefined;
  /** How big a gallery's cards are. Medium unless given. */
  size?: CoverSize | undefined;
}
/** A view as it may have been saved. Until there could be several, it had one `sort`, and `filters` without groups. */
export type SavedConfig = Omit<ViewConfig, "sorts"> & { sorts?: Sort[] | undefined; sort?: Sort | undefined };
export const PLAIN_VIEW: ViewConfig = { layout: "table", filters: [], sorts: [] };

/** A saved view in today's shape, whenever it was saved. What's stored stays as it is until someone saves over it. */
export function upgradeView(v: SavedConfig): ViewConfig {
  const { sort, sorts, filters, ...rest } = v;
  return { ...rest, filters: Array.isArray(filters) ? filters : [], sorts: Array.isArray(sorts) ? sorts : sort ? [sort] : [] };
}
/** Every condition, however deep. */
export const conditions = (nodes: FilterNode[]): Filter[] => nodes.flatMap((n) => (isGroup(n) ? conditions(n.of) : [n]));
/** The same view with more that has to be so. */
export const alsoWith = (v: ViewConfig, more: Filter[], any = false): ViewConfig => {
  const own = v.any && v.filters.length > 1 ? [{ any: true, of: v.filters }] : v.filters;
  const all = conditions(own.filter((n) => !isGroup(n)));
  const fresh = more.filter((m) => !all.some((f) => f.field === m.field && f.op === m.op && f.value === m.value));
  return { ...v, any: false, filters: [...own, ...(any && more.length > 1 ? [{ any, of: more }] : fresh)] };
};

export const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const typeOf = (fields: TableField[], id: string): FieldType | undefined => {
  if (id === NAME) return "text";
  const f = fields.find((x) => x.id === id);
  return f && !f.broken ? filterKind(f) : undefined;
};
export const canGroup = (f: TableField | undefined): boolean => f?.type === "choice" || f?.type === "person";

/** Kinds a table's rows can be put in groups by. */
export const canGroupRows = (f: TableField | undefined): boolean => !!f && !f.broken && ["choice", "choices", "person", "checkbox", "date", "rows"].includes(kindOf(f));
/** Kinds that can have a picture in them. */
export const canCover = (f: TableField | undefined): boolean => f?.type === "files" || f?.type === "url";
export const WIDTH = { least: 80, most: 800 } as const;
export const widthOf = (n: unknown): number | undefined => (typeof n === "number" && Number.isFinite(n) ? Math.round(Math.min(WIDTH.most, Math.max(WIDTH.least, n))) : undefined);

/** Every field in the order a view has them, and whether it shows them. */
export function columnsOf<F extends Pick<TableField, "id">>(fields: F[], v: Pick<ViewConfig, "columns" | "hideNew">): { field: F; hidden: boolean; width: number | undefined }[] {
  const own = (v.columns ?? []).flatMap((c) => {
    const field = fields.find((f) => f.id === c.id);
    return field ? [{ field, hidden: !!c.hidden, width: c.width }] : [];
  });
  return [...own, ...fields.filter((f) => !own.some((c) => c.field === f)).map((field) => ({ field, hidden: !!v.columns && !!v.hideNew, width: undefined }))];
}
/** The fields a view shows, in its order. */
export const shownFields = <F extends Pick<TableField, "id">>(fields: F[], v: Pick<ViewConfig, "columns" | "hideNew">): F[] => columnsOf(fields, v).flatMap((c) => (c.hidden ? [] : [c.field]));

export const isDated = (l: Layout): boolean => l === "calendar" || l === "timeline";

/** A view without what no longer fits: fields that went, or changed type since. */
export function cleanView(v: ViewConfig, fields: TableField[]): ViewConfig {
  const groupBy = canGroup(fields.find((f) => f.id === v.groupBy)) ? v.groupBy : fields.find(canGroup)?.id;
  const isDate = (id: string | undefined) => fields.some((f) => f.id === id && f.type === "date");
  const dateBy = isDate(v.dateBy) ? v.dateBy : fields.find((f) => f.type === "date")?.id;
  const endBy = v.endBy !== dateBy && isDate(v.endBy) ? v.endBy : undefined;
  const fits = (l: Layout) => (l === "board" ? !!groupBy : isDated(l) ? !!dateBy : l === "table" || l === "gallery");
  const makesSense = (f: Filter): boolean => {
    const type = typeOf(fields, f.field);
    if (!type || !OPS_FOR[type].includes(f.op)) return false;
    if (!needsValue(f.op)) return true;
    if (!f.value) return false;
    return type === "number" ? Number.isFinite(Number(f.value)) : type === "date" ? isDay(f.value) : true;
  };
  // A little more than people can add themselves, for what `alsoWith` puts around and after theirs.
  let room: number = TABLE_LIMITS.filters + 2;
  const tidy = (nodes: FilterNode[], deep: number): FilterNode[] =>
    nodes.flatMap((n): FilterNode[] => {
      if (!isGroup(n)) return makesSense(n) && room-- > 0 ? [n] : [];
      const of = deep <= TABLE_LIMITS.nested ? tidy(n.of, deep + 1) : [];
      return of.length ? [{ any: !!n.any, of }] : [];
    });
  const sorts = v.sorts.filter((x, i) => typeOf(fields, x.field) && v.sorts.findIndex((y) => y.field === x.field) === i).slice(0, TABLE_LIMITS.sorts);
  const seen = new Set<string>();
  const columns = Array.isArray(v.columns)
    ? v.columns.flatMap((c): Column[] => {
        if (!c || seen.has(c.id) || !(c.id === NAME || fields.some((f) => f.id === c.id))) return [];
        seen.add(c.id);
        const width = widthOf(c.width);
        return [{ id: c.id, ...(c.hidden && c.id !== NAME ? { hidden: true } : {}), ...(width ? { width } : {}) }];
      })
    : undefined;
  const group = cleanGroup(v.group, fields);
  const cover = canCover(fields.find((f) => f.id === v.cover)) ? v.cover : undefined;
  const size = v.size && v.size !== "medium" && Object.hasOwn(COVER_SIZES, v.size) ? v.size : undefined;
  return { layout: fits(v.layout) ? v.layout : "table", filters: tidy(v.filters, 0), ...(v.any ? { any: true } : {}), sorts: sorts.map((x) => ({ field: x.field, desc: !!x.desc })), ...(groupBy ? { groupBy } : {}), ...(dateBy ? { dateBy } : {}), ...(endBy ? { endBy } : {}), ...(columns ? { columns } : {}), ...(columns && v.hideNew ? { hideNew: true } : {}), ...(v.freeze ? { freeze: true } : {}), ...(group ? { group } : {}), ...(cover ? { cover } : {}), ...(size ? { size } : {}) };
}
function cleanGroup(g: Grouping | undefined, fields: TableField[]): Grouping | undefined {
  const field = g && fields.find((f) => f.id === g.field);
  if (!g || !field || !canGroupRows(field)) return undefined;
  const per = kindOf(field) === "date" && g.per && g.per !== "month" && Object.hasOwn(PERIODS, g.per) ? g.per : undefined;
  const order = g.order && g.order !== "up" && Object.hasOwn(GROUP_ORDERS, g.order) ? g.order : undefined;
  const closed = Array.isArray(g.closed) ? [...new Set(g.closed.filter((x) => typeof x === "string" && x.length <= 80))].slice(0, TABLE_LIMITS.closed) : [];
  const totals = Object.entries(g.totals && typeof g.totals === "object" ? g.totals : {}).filter(([id, how]) => {
    const f = fields.find((x) => x.id === id);
    return f && !f.broken && groupTotals(f).includes(how);
  });
  return { field: field.id, ...(per ? { per } : {}), ...(order ? { order } : {}), ...(g.hideEmpty ? { hideEmpty: true } : {}), ...(closed.length ? { closed } : {}), ...(totals.length ? { totals: Object.fromEntries(totals) } : {}) };
}
/** What can be made of a field's values in a group. A lookup has several in each row, so those are only counted. */
export const groupTotals = (f: TableField): Total[] => (f.type === "lookup" ? ["filled"] : totalsFor(f).filter((how) => how !== "list"));

/** Rows that go together, as a table shows them. */
export interface Group<T> {
  /** The option, person, linked row or start of the period they share. `NO_VALUE` for none. */
  key: string;
  label: string;
  rows: T[];
}
export const NO_VALUE = "none";
const DAY_MS = 86_400_000;
/** The first day of what a date is in, or its month. */
export function periodOf(day: string, per: Period = "month"): string {
  const d = day.slice(0, 10);
  if (per !== "week") return per === "day" ? d : d.slice(0, 7);
  const at = Date.parse(`${d}T00:00:00Z`);
  // Weeks start on Monday, as they do in the calendar. The one the year 0 starts in began the year before, which is written longer.
  return new Date(at - ((new Date(at).getUTCDay() + 6) % 7) * DAY_MS).toISOString().split("T")[0]!;
}
const say = (key: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${key}T00:00:00Z`));
const sayPeriod = (key: string, per: Period) => (per === "month" ? say(`${key}-01`, { month: "long", year: "numeric" }) : `${per === "week" ? "Week of " : ""}${say(key, { ...(per === "day" ? { weekday: "short" } : {}), day: "numeric", month: "long", year: "numeric" })}`);

/**
 * Puts rows in groups, keeping their order in each. One with several choices or
 * linked rows is in the group of each. There's always one for rows with nothing in the
 * field, unless it's empty and empty ones are hidden.
 */
export function grouped<T extends Named>(rows: T[], fields: TableField[], g: Grouping, words: Pick<Words, "person" | "link">): Group<T>[] {
  const field = fields.find((f) => f.id === g.field);
  if (!field) return [];
  const kind = kindOf(field);
  const per = g.per ?? "month";
  const label = (key: string): string => {
    if (key === NO_VALUE) return kind === "checkbox" ? "Not ticked" : "No value";
    if (kind === "checkbox") return "Ticked";
    if (kind === "date") return sayPeriod(key, per);
    if (kind === "person") return words.person(key);
    if (kind === "rows") return words.link(key) ?? GONE;
    return field.options?.find((o) => o.id === key)?.name ?? "";
  };
  const found = new Map<string, T[]>();
  // These are there whether or not a row has them.
  for (const key of kind === "checkbox" ? ["yes"] : (field.options ?? []).map((o) => o.id)) found.set(key, []);
  const none: T[] = [];
  const known = kind === "choice" || kind === "choices" ? new Set(found.keys()) : null;
  for (const r of rows) {
    const v = r.data[field.id];
    const keys = v === undefined ? [] : kind === "checkbox" ? ["yes"] : kind === "date" ? [periodOf(String(v), per)] : each(v).filter((x) => !known || known.has(x));
    for (const key of new Set(keys)) {
      const at = found.get(key);
      if (at) at.push(r);
      else found.set(key, [r]);
    }
    if (!keys.length) none.push(r);
  }
  const all = [...found].map(([key, some]): Group<T> => ({ key, label: label(key), rows: some }));
  const name = new Intl.Collator("en-GB", { numeric: true, sensitivity: "base" });
  if (kind === "date") all.sort((a, b) => (a.key < b.key ? -1 : 1));
  else if (kind === "person" || kind === "rows") all.sort((a, b) => name.compare(a.label, b.label) || (a.key < b.key ? -1 : 1));
  if (g.order === "down") all.reverse();
  else if (g.order === "most") all.sort((a, b) => b.rows.length - a.rows.length);
  else if (g.order === "fewest") all.sort((a, b) => a.rows.length - b.rows.length);
  return [...all, { key: NO_VALUE, label: label(NO_VALUE), rows: none }].filter((x) => !g.hideEmpty || x.rows.length);
}

/** One page of a table in groups: the ones on it, and which of their rows. What's folded away takes no room, and only its heading shows. */
export function pageOfGroups<T>(groups: Group<T>[], closed: string[], page: number, size: number): { pages: number; page: number; groups: (Group<T> & { closed: boolean; /** How many rows there are in all, here and on other pages. */ count: number; /** It began on an earlier page. */ more: boolean })[] } {
  const open = groups.map((g) => ({ ...g, count: g.rows.length, closed: closed.includes(g.key), rows: closed.includes(g.key) ? [] : g.rows }));
  const total = open.reduce((n, g) => n + g.rows.length, 0);
  const pages = Math.max(1, Math.ceil(total / size));
  const at = Math.min(pages, Math.max(1, page));
  const [from, to] = [(at - 1) * size, at * size];
  let start = 0;
  return {
    pages,
    page: at,
    groups: open.flatMap((g) => {
      const [first, last] = [start, start + g.rows.length];
      start = last;
      // A heading with nothing under it goes with what's before it, so it's on one page only.
      const here = g.rows.length ? first < to && last > from : first === 0 ? at === 1 : first > from && first <= to;
      return here ? [{ ...g, more: first < from, rows: g.rows.slice(Math.max(0, from - first), to - first) }] : [];
    }),
  };
}

/** What's known about a row besides what's in it. */
export interface RowFacts {
  number: number;
  createdAt: Date;
  createdBy: string;
  updatedAt: Date;
  /** Null when it was last changed before this was kept. */
  updatedBy: string | null;
}
export interface Named extends Partial<RowFacts> {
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

const OPPOSITE: Partial<Record<Op, Op>> = { hasnt: "has", isnt: "is" };

/** Whether one condition is so for a value. */
function holds(v: CellValue | undefined, type: FieldType | undefined, op: Op, want: string, me: string): boolean {
  switch (op) {
    case "empty":
      return v === undefined;
    case "filled":
      return v !== undefined;
    case "hasnt":
    case "isnt":
      return !holds(v, type, OPPOSITE[op]!, want, me);
    case "has":
      if (Array.isArray(v) || type === "choices") return each(v).includes(want);
      return String(v ?? "").toLowerCase().includes(want.toLowerCase());
    case "less":
      return v !== undefined && (v as number) < Number(want);
    case "more":
      return v !== undefined && (v as number) > Number(want);
    // One that comes with a time goes by its day.
    case "before":
      return v !== undefined && (v as string).slice(0, 10) < want;
    case "after":
      return v !== undefined && (v as string).slice(0, 10) > want;
    default:
      return type === "number" ? v === Number(want) : type === "person" ? v === (want === "me" ? me : want) : type === "text" ? String(v ?? "").toLowerCase() === want.toLowerCase() : type === "date" ? v !== undefined && String(v).slice(0, 10) === want : v === want;
  }
}

/** Whether a row is one of those a view shows. For a lookup, one of its values has to fit, and for "isn't" and "doesn't contain" none may. */
export function matches(r: Named, fields: TableField[], v: Pick<ViewConfig, "filters" | "any">, me: string): boolean {
  const fits = (n: FilterNode): boolean => {
    if (isGroup(n)) return n.any ? n.of.some(fits) : n.of.every(fits);
    const field = fields.find((x) => x.id === n.field);
    const type = typeOf(fields, n.field);
    const value = read(r, n.field);
    const want = n.value ?? "";
    if (field?.type !== "lookup" || !field.source || !needsValue(n.op)) return holds(value, type, n.op, want, me);
    const all = each(value).map((x) => sayAs(x, field.source!));
    const not = OPPOSITE[n.op];
    return not ? !all.some((x) => holds(x, type, not, want, me)) : all.some((x) => holds(x, type, n.op, want, me));
  };
  return !v.filters.length || fits({ any: !!v.any, of: v.filters });
}

const places = (v: CellValue, f: TableField) => each(v).map((id) => f.options!.findIndex((o) => o.id === id)).sort((a, b) => a - b);

/** Sorted copies of the rows. Empty cells come last either way, and ties keep their order. A lookup goes by its first value. */
export function sorted<T extends Named>(rows: T[], fields: TableField[], sorts: Sort[], words: Words): T[] {
  if (!sorts.length) return rows;
  const by = sorts.map((sort) => {
    const own = fields.find((f) => f.id === sort.field);
    const field = own && sourceOf(own);
    const key = (r: T): string | number | undefined => {
      const all = read(r, sort.field);
      const v = own?.type === "lookup" && all !== undefined ? sayAs(each(all)[0]!, field!) : all;
      if (v === undefined) return undefined;
      if (field?.type === "choice") return field.options!.findIndex((o) => o.id === v);
      // In the order the choices are in: first by the first one, then by the next.
      if (field?.type === "choices") return places(v, field).join(" ");
      if (field && kindOf(field) === "person") return words.person(v as string);
      if (field && isPointing(field)) return words.link(each(v)[0]!);
      return typeof v === "boolean" ? 0 : (v as string | number);
    };
    return { key, way: sort.desc ? -1 : 1 };
  });
  const order = new Intl.Collator("en-GB", { numeric: true, sensitivity: "base" });
  return rows
    .map((r) => ({ r, k: by.map((b) => b.key(r)) }))
    .sort((a, b) => {
      for (const [i, { way }] of by.entries()) {
        const [x, y] = [a.k[i], b.k[i]];
        const d = x === undefined || y === undefined ? Number(x === undefined) - Number(y === undefined) : way * (typeof x === "number" && typeof y === "number" ? x - y : order.compare(String(x), String(y)));
        if (d) return d;
      }
      return 0;
    })
    .map((x) => x.r);
}

/** A value as words, for lists, history and search. */
export function display(v: CellValue | undefined, field: Pick<TableField, "type" | "options" | "result" | "total" | "format" | "source">, words: Pick<Words, "person" | "link">): string {
  if (v === undefined) return "";
  if (field.total?.how === "percent") return `${v as number}%`;
  if (field.type === "lookup") return field.source ? each(v).map((x) => display(sayAs(x, field.source!), field.source!, words)).join(", ") : "";
  if (field.type === "duration") return sayDuration(v as number);
  if (field.type === "rating") return `${v as number} of ${RATING}`;
  // Down to the minute is enough to read.
  if (field.type === "created" || field.type === "edited") return String(v).slice(0, 16);
  switch (kindOf(field)) {
    case "number":
      return sayNumber(v as number, field.format);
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
  // Not how it's shown, which may round it.
  if (field.type === "number" || field.type === "rating") return String(v);
  return display(v, field, { person: words.person, link: () => undefined });
}

/** A number written the way its field shows it, as spreadsheets copy them: "£1,234.50" or "25%". */
const unformatted = (t: string, format: string | undefined): string => {
  if (format === "percent") return t.replace(/\s?%$/, "");
  if (!format) return t;
  const bare = t.replace(/[\p{Sc}\s\u00a0]|[A-Z]{2,3}(?=[\p{Sc}\s\u00a0])/gu, "").replace(new RegExp(format, "i"), "");
  return /^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(bare) ? bare.replaceAll(",", "") : bare;
};

const YES = ["yes", "true", "x", "1", "y", "✓"];
const NO = ["no", "false", "0", "n", ""];

export interface Reader {
  people: { id: string; name: string; email: string }[];
  /** Finds an option by name, or adds one. Undefined when there's no room. */
  option(name: string): string | undefined;
  /** Finds a row of the database a field links to by its name, when only one has it. */
  row?(name: string): string | undefined;
  /** How the field shows its numbers. */
  format?: string | undefined;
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
    case "number": {
      const n = unformatted(t, r.format);
      return /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(n) && Number.isFinite(Number(n)) ? Number(n) : undefined;
    }
    case "rating":
      return /^\d+$/.test(t.replace(` of ${RATING}`, "")) ? fits(Number(t.replace(` of ${RATING}`, "")), "rating") : undefined;
    case "duration":
      return readDuration(t);
    case "url":
      return readUrl(t);
    case "email":
      return t.length <= 254 && EMAIL.test(t) ? t : undefined;
    case "phone":
      return t.length <= 40 && PHONE.test(t) && (t.match(/\d/g)?.length ?? 0) >= 3 ? t : undefined;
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
    // Worked out, so there's nothing to read.
    default:
      return undefined;
  }
}

/**
 * Cells copied from a spreadsheet: tabs between them and a line for each row, with
 * quotes around any that hold either. Null when it's a single value, or not cells at all.
 */
export function readPasted(text: string): string[][] | null {
  if (!/[\t\n\r]/.test(text.replace(/(\r\n|\n|\r)$/, ""))) return null;
  const rows: string[][] = [[]];
  const cell = /(?:"((?:[^"]|"")*)"(?=\t|\r|\n|$)|([^\t\r\n]*))(\t|\r\n|\n|\r|$)/y;
  for (let at = 0; at <= text.length; at = cell.lastIndex) {
    cell.lastIndex = at;
    const m = cell.exec(text)!;
    rows.at(-1)!.push(m[1] !== undefined ? m[1].replaceAll('""', '"') : (m[2] ?? ""));
    if (!m[3]) break;
    if (m[3] !== "\t") {
      // Spreadsheets end the last row too.
      if (cell.lastIndex === text.length) break;
      rows.push([]);
    }
  }
  return rows;
}
