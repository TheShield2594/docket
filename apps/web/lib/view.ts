import { NAME, type Filter, type Op, type ViewConfig } from "@platform/team/table";

export type Search = Record<string, string | string[] | undefined>;
export const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** How a database is being looked at, when the address says so. The server drops anything that makes no sense. */
export function viewFrom(p: Search): ViewConfig | undefined {
  if (!first(p.layout)) return undefined;
  const sort = first(p.sort);
  return {
    layout: first(p.layout) === "board" ? "board" : "table",
    filters: [p.f ?? []].flat().flatMap((x): Filter[] => {
      const [field, op, ...value] = x.split(".");
      return field && op ? [{ field, op: op as Op, value: value.join(".") || undefined }] : [];
    }),
    sort: sort ? { field: sort.replace(/^-/, "") || NAME, desc: sort.startsWith("-") } : undefined,
    groupBy: first(p.by),
  };
}

/** The address for looking at it this way. */
export function viewQuery(c: ViewConfig, viewId?: string | null): URLSearchParams {
  const q = new URLSearchParams();
  if (viewId) q.set("view", viewId);
  q.set("layout", c.layout);
  if (c.groupBy) q.set("by", c.groupBy);
  if (c.sort) q.set("sort", `${c.sort.desc ? "-" : ""}${c.sort.field}`);
  for (const f of c.filters) q.append("f", [f.field, f.op, ...(f.value ? [f.value] : [])].join("."));
  return q;
}
