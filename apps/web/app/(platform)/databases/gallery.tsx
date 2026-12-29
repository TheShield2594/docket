"use client";

import type { EntityRef } from "@platform/team/model";
import type { RowView } from "@platform/team/server";
import { kindOf, shownFields, type TableField, type ViewConfig } from "@platform/team/table";
import { useState } from "react";
import { factsOf, picturesOf } from "@/lib/cards";
import type { Person } from "./cell";
import { Beside, RowLink, Written } from "./row-link";
import { Words } from "./words";

/** The first of them that loads. Until one has, and if none do, the start of the row's name is there instead. */
function Cover({ from, name }: { from: string[]; name: string }) {
  const [failed, setFailed] = useState<string[]>([]);
  const [loaded, setLoaded] = useState<string>();
  const src = from.find((x) => !failed.includes(x));
  return (
    <div className="shot__cover" aria-hidden="true">
      {(!src || loaded !== src) && <span>{[...name.trim()][0]?.toUpperCase() ?? "–"}</span>}
      {src && <img key={src} src={src} alt="" loading="lazy" decoding="async" draggable={false} referrerPolicy="no-referrer" onLoad={() => setLoaded(src)} onError={() => setFailed((was) => [...was, src])} />}
    </div>
  );
}

/** Rows as cards with a picture each. Pressing one opens it. */
export function Gallery({ databaseId, name, fields, rows, refs, people, config }: { databaseId: string; name: string; fields: TableField[]; rows: RowView[]; refs: Record<string, EntityRef>; people: Person[]; config: ViewConfig }) {
  const cover = fields.find((f) => f.id === config.cover);
  const chosen = shownFields(fields, config).filter((f) => f !== cover);
  return (
    <ul className={`shots shots--${config.size ?? "medium"}`} aria-label={`${name}, rows`}>
      {rows.map((r) => {
        const title = r.name || "Untitled";
        const facts = factsOf(r, chosen, config);
        const from = picturesOf(cover, cover && r.data[cover.id], refs);
        return (
          <li key={r.id} data-row className="shot">
            {cover && <Cover key={from.join()} from={from} name={r.name} />}
            <div className="shot__words">
              <p className="shot__name">
                <RowLink databaseId={databaseId} rowId={r.id}>
                  {title}
                </RowLink>
                <Written on={r.written} />
                <Beside databaseId={databaseId} rowId={r.id} title={title} />
              </p>
              <Card facts={facts} row={r} refs={refs} people={people} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** What a card says about its row. */
export const Card = ({ facts, row, refs, people }: { facts: TableField[]; row: RowView; refs: Record<string, EntityRef>; people: Person[] }) =>
  facts.length ? (
    <p className="card__meta">
      {facts.map((f) => (
        <span key={f.id} title={f.name}>
          {kindOf(f) === "checkbox" ? f.name : <Words field={f} value={row.data[f.id]} refs={refs} people={people} plain />}
        </span>
      ))}
    </p>
  ) : null;
