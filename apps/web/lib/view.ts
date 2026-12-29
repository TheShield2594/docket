import { columnsOf, isGroup, LAYOUTS, NAME, type Column, type CoverSize, type Filter, type FilterNode, type GroupOrder, type Layout, type Op, type Period, type TableField, type Total, type ViewConfig } from "@platform/team/table";

export type Search = Record<string, string | string[] | undefined>;
export const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** In an address, a group of filters is between one of these and `END`, among the others. No field's ID has a bracket. */
const ALL = "(all";
const ANY = "(any";
const END = ")";

function filtersFrom(list: string[]): FilterNode[] {
  const top: FilterNode[] = [];
  const open = [top];
  for (const x of list) {
    if (x === ALL || x === ANY) {
      const group = { any: x === ANY, of: [] };
      open.at(-1)!.push(group);
      open.push(group.of);
    } else if (x === END) {
      if (open.length > 1) open.pop();
    } else {
      const [field, op, ...value] = x.split(".");
      if (field && op) open.at(-1)!.push({ field, op: op as Op, value: value.join(".") || undefined } satisfies Filter);
    }
  }
  return top;
}
const filtersTo = (nodes: FilterNode[]): string[] => nodes.flatMap((n) => (isGroup(n) ? [n.any ? ANY : ALL, ...filtersTo(n.of), END] : [[n.field, n.op, ...(n.value ? [n.value] : [])].join(".")]));

/** Each field is `<id>`, with `-` before it when it's hidden and `.<width>` after it. They're in one parameter, as there can be fifty. */
const columnsTo = (list: Column[]): string => list.map((c) => `${c.hidden ? "-" : ""}${c.id}${c.width ? `.${c.width}` : ""}`).join("*");
const columnsFrom = (text: string): Column[] =>
  text
    .split("*")
    .slice(0, 100)
    .flatMap((x) => {
      const [id, width] = x.replace(/^-/, "").split(".");
      return id ? [{ id, ...(x.startsWith("-") ? { hidden: true } : {}), ...(width ? { width: Number(width) } : {}) }] : [];
    });

/** How a database is being looked at, when the address says so. The server drops anything that makes no sense. */
export function viewFrom(p: Search): ViewConfig | undefined {
  if (!first(p.layout)) return undefined;
  const columns = first(p.col);
  const group = first(p.group);
  const totals = [p.sum ?? []].flat().slice(0, 50).flatMap((x) => (x.includes(".") ? [[x.slice(0, x.lastIndexOf(".")), x.slice(x.lastIndexOf(".") + 1) as Total] as const] : []));
  const closed = [p.closed ?? []].flat();
  return {
    layout: LAYOUTS.find((l: Layout) => l === first(p.layout)) ?? "table",
    // Addresses are typed and pasted by people, so this only reads so many.
    filters: filtersFrom([p.f ?? []].flat().slice(0, 500)),
    any: first(p.match) === "any" || undefined,
    sorts: [p.sort ?? []].flat().flatMap((s) => (s ? [{ field: s.replace(/^-/, "") || NAME, desc: s.startsWith("-") }] : [])),
    groupBy: first(p.by),
    dateBy: first(p.date),
    endBy: first(p.end),
    ...(columns !== undefined ? { columns: columnsFrom(columns) } : {}),
    ...(first(p.new) === "hidden" ? { hideNew: true } : {}),
    ...(first(p.freeze) ? { freeze: true } : {}),
    ...(group ? { group: { field: group, per: first(p.per) as Period | undefined, order: first(p.order) as GroupOrder | undefined, ...(first(p.empty) === "hidden" ? { hideEmpty: true } : {}), ...(closed.length ? { closed } : {}), ...(totals.length ? { totals: Object.fromEntries(totals) } : {}) } } : {}),
    ...(first(p.cover) ? { cover: first(p.cover) } : {}),
    ...(first(p.size) ? { size: first(p.size) as CoverSize } : {}),
  };
}

/** The address for looking at it this way. `at` is the month a calendar shows. */
export function viewQuery(c: ViewConfig, viewId?: string | null, at?: string): URLSearchParams {
  const q = new URLSearchParams();
  if (viewId) q.set("view", viewId);
  q.set("layout", c.layout);
  if (at) q.set("at", at);
  if (c.groupBy) q.set("by", c.groupBy);
  if (c.dateBy) q.set("date", c.dateBy);
  if (c.endBy) q.set("end", c.endBy);
  for (const s of c.sorts) q.append("sort", `${s.desc ? "-" : ""}${s.field}`);
  if (c.columns) q.set("col", columnsTo(c.columns));
  if (c.hideNew) q.set("new", "hidden");
  if (c.freeze) q.set("freeze", "1");
  if (c.group) {
    q.set("group", c.group.field);
    if (c.group.per) q.set("per", c.group.per);
    if (c.group.order) q.set("order", c.group.order);
    if (c.group.hideEmpty) q.set("empty", "hidden");
    for (const key of c.group.closed ?? []) q.append("closed", key);
    for (const [field, how] of Object.entries(c.group.totals ?? {})) q.append("sum", `${field}.${how}`);
  }
  if (c.cover) q.set("cover", c.cover);
  if (c.size) q.set("size", c.size);
  if (c.any) q.set("match", "any");
  for (const f of filtersTo(c.filters)) q.append("f", f);
  return q;
}

/** The view with its fields in this order, each shown or not. One that ends up as the database has them says nothing about them, so it keeps following it. Cards show only a few fields when nobody has chosen, so there a choice of all of them is kept, and no list at all goes back to that. */
export function withColumns(c: ViewConfig, fields: TableField[], list: Column[], o: { hideNew?: boolean | undefined } = { hideNew: c.hideNew }): ViewConfig {
  const { columns: _, hideNew: __, ...rest } = c;
  const own = list.filter((x) => x.id !== NAME);
  const cards = c.layout === "board" || c.layout === "gallery";
  const plain = !o.hideNew && !(cards && own.length) && list.every((x) => !x.hidden && !x.width) && own.every((x, i) => x.id === fields[i]?.id);
  return plain ? rest : { ...rest, columns: list, ...(o.hideNew ? { hideNew: true } : {}) };
}
/** Every field as this view has it, and the name if its width was changed. What `withColumns` takes. */
export const listColumns = (c: ViewConfig, fields: TableField[]): Column[] => [...(c.columns ?? []).filter((x) => x.id === NAME && x.width), ...columnsOf(fields, c).map((x) => ({ id: x.field.id, ...(x.hidden ? { hidden: true } : {}), ...(x.width ? { width: x.width } : {}) }))];
/** With one of them that wide, or as wide as it needs with nothing given. */
export function withWidth(c: ViewConfig, fields: TableField[], id: string, width: number | undefined): ViewConfig {
  const list = listColumns(c, fields).filter((x) => x.id !== NAME || id !== NAME);
  if (id === NAME) return withColumns(c, fields, [...(width ? [{ id: NAME, width }] : []), ...list]);
  return withColumns(c, fields, list.map(({ width: was, ...x }) => (x.id === id ? { ...x, ...(width ? { width } : {}) } : { ...x, ...(was ? { width: was } : {}) })));
}
/** With one of them moved to where another is now. */
export function withMoved(c: ViewConfig, fields: TableField[], id: string, to: string): ViewConfig {
  const list = listColumns(c, fields);
  const [from, at] = [list.findIndex((x) => x.id === id), list.findIndex((x) => x.id === to)];
  if (from < 0 || at < 0 || from === at || id === NAME || to === NAME) return c;
  const next = list.filter((_, i) => i !== from);
  next.splice(at, 0, list[from]!);
  return withColumns(c, fields, next);
}
/** With a group folded away, or opened again. */
export const withFolded = (c: ViewConfig, key: string, closed: boolean): ViewConfig => (c.group ? { ...c, group: { ...c.group, closed: [...(c.group.closed ?? []).filter((x) => x !== key), ...(closed ? [key] : [])] } } : c);
