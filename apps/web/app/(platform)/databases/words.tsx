import type { EntityRef } from "@platform/team/model";
import { display, each, GONE, isComputed, isPointing, kindOf, type CellValue, type TableField } from "@platform/team/table";
import Link from "@/components/link";
import { RichLine } from "@/components/rich";
import { dayLabel } from "@/lib/dates";
import type { Person } from "./cell";

/** How many of a long list a cell shows. */
export const FEW = 10;

/** A value to read, not change. */
export function Words({ field, value, refs, people, plain = false, long = false }: { field: TableField; value: CellValue | undefined; /** What it points at, where this person may see it. */ refs: Record<string, EntityRef>; people: Person[]; plain?: boolean; /** Shows all of a long list. */ long?: boolean }) {
  if (field.broken) return plain ? null : <span className="note" title={field.broken}>Can&apos;t be worked out</span>;
  if (value === undefined) return null;
  if (isPointing(field) && !plain) {
    const all = each(value);
    const some = long ? all : all.slice(0, FEW);
    return (
      <span className="points">
        {some.map((p) => (refs[p] ? <Link key={p} href={refs[p].href}>{refs[p].title}</Link> : <span key={p} className="note">{GONE}</span>))}
        {all.length > some.length && <span className="note">and {all.length - some.length} more</span>}
      </span>
    );
  }
  if (field.type === "choices" && !plain)
    return (
      <span className="picks">
        {(field.options ?? []).filter((o) => each(value).includes(o.id)).map((o) => (
          <span key={o.id} className="pick">
            {o.name}
          </span>
        ))}
      </span>
    );
  if (kindOf(field) === "date") return <time dateTime={String(value)}>{dayLabel(String(value))} {String(value).slice(0, 4)}</time>;
  if (kindOf(field) === "text" && !isComputed(field.type) && !plain) return <RichLine text={String(value)} />;
  return <>{display(value, field, { person: (id) => people.find((p) => p.id === id)?.name ?? "Former member", link: (p) => refs[p]?.title })}</>;
}
