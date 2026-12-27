import type { EntityRef } from "@platform/team/model";
import { display, each, type CellValue, type TableField } from "@platform/team/table";
import Link from "@/components/link";
import { RichLine } from "@/components/rich";
import { dayLabel } from "@/lib/dates";
import type { Person } from "./cell";

/** A value to read, not change. */
export function Words({ field, value, target, people, plain = false }: { field: TableField; value: CellValue | undefined; target?: EntityRef | undefined; people: Person[]; plain?: boolean }) {
  if (value === undefined) return null;
  if (field.type === "link" && target && !plain) return <Link href={target.href}>{target.title}</Link>;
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
  if (field.type === "date") return <time dateTime={String(value)}>{dayLabel(String(value))} {String(value).slice(0, 4)}</time>;
  if (field.type === "text" && !plain) return <RichLine text={String(value)} />;
  return <>{display(value, field, { person: (id) => people.find((p) => p.id === id)?.name ?? "Former member", link: () => target?.title })}</>;
}
