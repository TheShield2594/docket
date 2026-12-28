import { LAYOUTS, NAME, type Layout, type Filter, type Op, type ViewConfig } from "@platform/team/table";

export type Search = Record<string, string | string[] | undefined>;
export const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** How a database is being looked at, when the address says so. The server drops anything that makes no sense. */
export function viewFrom(p: Search): ViewConfig | undefined {
  if (!first(p.layout)) return undefined;
  const sort = first(p.sort);
  return {
    layout: LAYOUTS.find((l: Layout) => l === first(p.layout)) ?? "table",
    filters: [p.f ?? []].flat().flatMap((x): Filter[] => {
      const [field, op, ...value] = x.split(".");
      return field && op ? [{ field, op: op as Op, value: value.join(".") || undefined }] : [];
    }),
    sort: sort ? { field: sort.replace(/^-/, "") || NAME, desc: sort.startsWith("-") } : undefined,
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
  if (c.sort) q.set("sort", `${c.sort.desc ? "-" : ""}${c.sort.field}`);
  for (const f of c.filters) q.append("f", [f.field, f.op, ...(f.value ? [f.value] : [])].join("."));
  return q;
}
