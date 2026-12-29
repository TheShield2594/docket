/** What a row looks like as a card, on a board or in a gallery. */
import type { EntityRef } from "@platform/team/model";
import type { RowView } from "@platform/team/server";
import { each, hrefOf, type CellValue, type TableField, type ViewConfig } from "@platform/team/table";

/** Files that may be a picture. Whether they are is only known once they load, so this goes by their names. */
const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

/** The addresses to try for a row's picture, first to last. */
export function picturesOf(field: TableField | undefined, value: CellValue | undefined, refs: Record<string, EntityRef>): string[] {
  if (!field || value === undefined) return [];
  if (field.type === "files") return each(value).flatMap((p) => (refs[p] && PICTURE.test(refs[p].title) ? [`/api/files/${refs[p].id}?view`] : []));
  const href = field.type === "url" ? hrefOf("url", String(value)) : undefined;
  return href ? [href] : [];
}

/** How many filled-in fields a card has room for, where nobody has chosen which. */
const FEW = 4;
/** The fields a card shows: those with something in them. */
export const factsOf = (r: RowView, fields: TableField[], config: ViewConfig): TableField[] => {
  const filled = fields.filter((f) => r.data[f.id] !== undefined);
  return config.columns ? filled : filled.slice(0, FEW);
};
