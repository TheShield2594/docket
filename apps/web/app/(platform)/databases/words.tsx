import { useClock } from "@/components/clock";
import type { EntityRef } from "@platform/team/model";
import { display, each, GONE, hrefOf, isComputed, isPointing, kindOf, RATING, sayAs, type CellValue, type TableField } from "@platform/team/table";
import Link from "@/components/link";
import { RichLine } from "@/components/rich";
import { dayLabel, sayTime } from "@/lib/dates";
import type { Person } from "./cell";

/** How many of a long list a cell shows. */
export const FEW = 10;

/** A value to read, not change. */
export function Words({ field, value, refs, people, plain = false, long = false }: { field: TableField; value: CellValue | undefined; /** What it points at, where this person may see it. */ refs: Record<string, EntityRef>; people: Person[]; plain?: boolean; /** Shows all of a long list. */ long?: boolean }) {
  const clock = useClock();
  if (field.broken) return plain ? null : <span className="note" title={field.broken}>Can&apos;t be worked out</span>;
  if (field.closed === "hidden" && long) return <span className="note">In a private database</span>;
  if (value === undefined) return null;
  if (field.type === "lookup" && field.source && !isPointing(field) && !plain) {
    const all = each(value);
    const some = long ? all : all.slice(0, FEW);
    return (
      <span className="picks">
        {some.map((v, i) => (
          <span key={i} className="pick">
            <Words field={field.source!} value={sayAs(v, field.source!)} refs={refs} people={people} plain={kindOf(field.source!) !== "text"} />
          </span>
        ))}
        {all.length > some.length && <span className="note">and {all.length - some.length} more</span>}
      </span>
    );
  }
  if (isPointing(field) && !plain) {
    const all = each(value);
    const some = long ? all : all.slice(0, FEW);
    return (
      <span className="points">
        {some.map((p, i) => (refs[p] ? <Link key={i} href={refs[p].href}>{refs[p].title}</Link> : <span key={i} className="note">{GONE}</span>))}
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
  if (field.type === "rating")
    return (
      <span className="stars" role="img" aria-label={`${value as number} of ${RATING}`}>
        {"★".repeat(value as number)}
        {"☆".repeat(RATING - (value as number))}
      </span>
    );
  if (field.type === "created" || field.type === "edited")
    return (
      <time dateTime={String(value).replace(" ", "T")}>
        {dayLabel(String(value).slice(0, 10))} {String(value).slice(0, 4)}, {sayTime(String(value).slice(11, 16), clock)}
      </time>
    );
  if (kindOf(field) === "date") return <time dateTime={String(value)}>{dayLabel(String(value))} {String(value).slice(0, 4)}</time>;
  const href = plain ? undefined : hrefOf(field.type, String(value));
  if (href)
    return (
      <a href={href} {...(field.type === "url" ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})}>
        {String(value).replace(/^https?:\/\//i, "")}
      </a>
    );
  if (kindOf(field) === "text" && !isComputed(field.type) && !plain) return <RichLine text={String(value)} />;
  return <>{display(value, field, { person: (id) => people.find((p) => p.id === id)?.name ?? "Former member", link: (p) => refs[p]?.title })}</>;
}
