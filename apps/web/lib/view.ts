import { isGroup, LAYOUTS, NAME, type Filter, type FilterNode, type Layout, type Op, type ViewConfig } from "@platform/team/table";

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

/** How a database is being looked at, when the address says so. The server drops anything that makes no sense. */
export function viewFrom(p: Search): ViewConfig | undefined {
  if (!first(p.layout)) return undefined;
  return {
    layout: LAYOUTS.find((l: Layout) => l === first(p.layout)) ?? "table",
    // Addresses are typed and pasted by people, so this only reads so many.
    filters: filtersFrom([p.f ?? []].flat().slice(0, 500)),
    any: first(p.match) === "any" || undefined,
    sorts: [p.sort ?? []].flat().flatMap((s) => (s ? [{ field: s.replace(/^-/, "") || NAME, desc: s.startsWith("-") }] : [])),
    groupBy: first(p.by),
    dateBy: first(p.date),
    endBy: first(p.end),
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
  if (c.any) q.set("match", "any");
  for (const f of filtersTo(c.filters)) q.append("f", f);
  return q;
}
