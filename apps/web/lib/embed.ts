import type { EntityRef } from "@platform/team/model";
import type { RowGroup, RowView } from "@platform/team/server";
import type { TableField, ViewConfig } from "@platform/team/table";
import type { Embed } from "@platform/team/text";

/** A database view as shown inside a note. */
export interface EmbeddedView {
  name: string;
  view: string | null;
  /** The view asked for has been deleted, so this is every row. */
  lostView: boolean;
  fields: TableField[];
  config: ViewConfig;
  rows: RowView[];
  /** When its rows are in groups. */
  groups: RowGroup[] | null;
  refs: Record<string, EntityRef>;
  total: number;
  /** Whether there are rows past these. */
  more: boolean;
  people: { id: string; name: string }[];
  /** Whether the person looking may change its rows. Each change is checked again as it's made. */
  canEdit: boolean;
  /** Files added to it are private too, then. */
  isPrivate: boolean;
}

/** The parts of a database page's address that say which rows, in what order. */
const KEEP = ["view", "layout", "by", "date", "end", "sort", "match", "f", "col", "new", "freeze", "group", "per", "order", "empty", "closed", "sum", "cover", "size"];

/** What to show for the address of a database's page here, as someone pastes it. */
export function embedFrom(text: string, origin: string): Omit<Embed, "label"> | null {
  const t = text.trim();
  if (/\s/.test(t) || !URL.canParse(t)) return null;
  const url = new URL(t);
  const m = /^\/databases\/([A-Za-z0-9_]{1,64})\/?$/.exec(url.pathname);
  if (url.origin !== origin || !m) return null;
  const q = new URLSearchParams([...url.searchParams].filter(([k]) => KEEP.includes(k)));
  // More than a note's line can hold: it stays a link.
  return q.toString().length > 2000 ? null : { id: m[1]!, query: q.toString() };
}
