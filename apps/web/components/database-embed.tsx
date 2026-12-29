"use client";

import type { LiveTopic } from "@platform/team/model";
import type { RowGroup, RowView } from "@platform/team/server";
import { kindOf, NAME, shownFields, TOTALS, type TableField } from "@platform/team/table";
import type { Embed } from "@platform/team/text";
import { useEffect, useId, useState, type CSSProperties } from "react";
import { Cell, FilesGo } from "@/app/(platform)/databases/cell";
import { Card, Gallery } from "@/app/(platform)/databases/gallery";
import { RowLink, Written } from "@/app/(platform)/databases/row-link";
import { Words } from "@/app/(platform)/databases/words";
import { factsOf } from "@/lib/cards";
import type { EmbeddedView } from "@/lib/embed";
import { viewQuery, withFolded } from "@/lib/view";
import Link from "./link";
import { TOPIC } from "./refs";
import type { LiveDetail } from "./shell";

type State = { view?: EmbeddedView; error?: string };

/** Reads the view as whoever is looking, and again whenever something in it may have changed. */
function useView(id: string, query: string): State {
  const [state, setState] = useState<State>({});
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let topics = new Set<LiveTopic>(["databases"]);
    const stop = new AbortController();
    /** Links and totals change with rows of other databases. */
    let wide = false;
    let shown = new Set<string>();
    let turn = 0;
    const load = async () => {
      timer = undefined;
      const mine = ++turn;
      try {
        const res = await fetch(`/api/databases/${id}/view?${query}`, { signal: stop.signal });
        const next: State = res.ok ? { view: (await res.json()) as EmbeddedView } : res.status < 500 ? { error: "This database was deleted, or you can't see it." } : { error: "This database couldn't be loaded." };
        if (mine !== turn || stop.signal.aborted) return;
        // What cells link to is shown by name, so a change to one of those matters too.
        topics = new Set(["databases", ...Object.values(next.view?.refs ?? {}).flatMap((r) => TOPIC[r.kind] ?? [])]);
        wide = !!next.view?.fields.some((f) => f.type === "rows");
        shown = new Set(next.view?.rows.map((r) => r.id));
        setState(next);
      } catch {
        // Offline: keep showing what's here. Being back asks again.
        if (mine === turn && !stop.signal.aborted) setState((was) => (was.view ? was : { error: "This database will show once you're back online." }));
      }
    };
    const soon = (ms: number) => (timer ??= setTimeout(() => void load(), ms));
    const onLive = (event: Event) => {
      const e = (event as CustomEvent<LiveDetail>).detail;
      // Text in one of its rows: the first of it puts a mark beside the name.
      if (e.data === undefined && e.topic === "rows" && e.id && shown.has(e.id)) soon(3000);
      else if (e.data === undefined && topics.has(e.topic) && (e.topic !== "databases" || wide || !e.id || e.id === id)) soon(300);
    };
    const onOpen = () => soon(0);
    void load();
    window.addEventListener("team-live", onLive);
    window.addEventListener("team-live-open", onOpen);
    return () => {
      stop.abort();
      clearTimeout(timer);
      window.removeEventListener("team-live", onLive);
      window.removeEventListener("team-live-open", onOpen);
    };
  }, [id, query]);
  return state;
}

/** A database view inside a note. Its cells can be changed there by whoever could change them in the database. */
export function DatabaseEmbed({ label, id, query }: Embed) {
  /** With other groups folded away than the note says. Only for whoever is looking, until they leave. */
  const [folded, setFolded] = useState<{ of: string; query: string } | null>(null);
  const { view: v, error } = useView(id, folded?.of === query ? folded.query : query);
  const heading = useId();
  const [bad, setBad] = useState<string>();
  if (!v) return <p className="embed note">{error ?? `Loading ${label}…`}</p>;
  const by = v.config.layout === "board" ? v.fields.find((f) => f.id === v.config.groupBy) : undefined;
  const href = `/databases/${id}${query && !v.lostView ? `?${query}` : ""}`;
  return (
    <section className="embed" aria-labelledby={heading}>
      <p className="embed__head">
        <Link href={href} id={heading}>
          {v.name}
          {v.view && `: ${v.view}`}
        </Link>
        <span className="note">
          {v.total === 1 ? "1 row" : `${v.total.toLocaleString("en-GB")} rows`}
          {v.lostView && ". The view this showed was deleted, so this is every row"}
        </span>
      </p>
      <FilesGo value={v.isPrivate ? "private" : "shared"}>
      {v.total === 0 ? <p className="note">{v.config.filters.length ? "No rows match its filters." : "No rows yet."}</p> : by ? <Columns id={id} v={v} by={by} onError={setBad} /> : v.config.layout === "gallery" ? <Gallery databaseId={id} name={v.name} fields={v.fields} rows={v.rows} refs={v.refs} people={v.people} config={v.config} /> : <Rows id={id} v={v} heading={heading} onError={setBad} onFold={(g) => setFolded({ of: query, query: viewQuery(withFolded(v.config, g.key, !g.closed), new URLSearchParams(query).get("view")).toString() })} />}
      </FilesGo>
      {bad && (
        <p className="form-error" role="alert">
          {bad}
        </p>
      )}
      {v.more && (
        <p className="note">
          These are the first {v.rows.length}. <Link href={href}>See them all</Link>
        </p>
      )}
    </section>
  );
}

const titled = (name: string) => name || "Untitled";

type OnError = (message: string | undefined) => void;

function Rows({ id, v, heading, onError, onFold }: { id: string; v: EmbeddedView; heading: string; onError: OnError; onFold(g: RowGroup): void }) {
  const fields = shownFields(v.fields, v.config);
  const sized = (field: string): CSSProperties | undefined => {
    const width = v.config.columns?.find((c) => c.id === field)?.width;
    return width ? { width, minWidth: width, maxWidth: width } : undefined;
  };
  const row = (r: RowView) => (
    <tr key={r.id}>
      <th scope="row" style={sized(NAME)}>
        <RowLink databaseId={id} rowId={r.id}>
          {titled(r.name)}
        </RowLink>{" "}
        <Written on={r.written} />
      </th>
      {fields.map((f) => (
        <td key={f.id} className={`is-${kindOf(f)}`} style={sized(f.id)}>
          {v.canEdit ? <Cell databaseId={id} rowId={r.id} field={f} value={r.data[f.id]} refs={v.refs} people={v.people} label={`${f.name}, ${titled(r.name)}`} onError={onError} /> : <Words field={f} value={r.data[f.id]} refs={v.refs} people={v.people} />}
        </td>
      ))}
    </tr>
  );
  const byId = new Map(v.rows.map((r) => [r.id, r]));
  return (
    <div className={["grid", v.canEdit && "is-open", v.config.freeze && "is-frozen"].filter(Boolean).join(" ")} role="region" aria-labelledby={heading} tabIndex={0}>
      <table>
        <thead>
          <tr>
            {[{ id: NAME, name: "Name" }, ...fields].map((f) => (
              <th key={f.id} scope="col" style={sized(f.id)} aria-sort={v.config.sorts[0]?.field === f.id ? (v.config.sorts[0].desc ? "descending" : "ascending") : undefined}>
                {f.name}
              </th>
            ))}
          </tr>
        </thead>
        {v.groups ? (
          v.groups.map((g) => (
            <tbody key={g.key}>
              <tr className="grid__group">
                <th scope="rowgroup" colSpan={fields.length + 1}>
                  <button type="button" className="quiet" aria-expanded={!g.closed} onClick={() => onFold(g)}>
                    <span aria-hidden="true">{g.closed ? "▸" : "▾"}</span> {g.label}
                  </button>{" "}
                  <span className="count">{g.count}</span>
                  {g.totals.filter((x) => x.text).map((x) => (
                    <span key={x.field} className="grid__total">
                      <span className="note">
                        {v.fields.find((f) => f.id === x.field)?.name}, {TOTALS[x.how].toLowerCase()}
                      </span>{" "}
                      {x.text}
                    </span>
                  ))}
                </th>
              </tr>
              {g.rowIds.flatMap((x) => byId.get(x) ?? []).map(row)}
            </tbody>
          ))
        ) : (
          <tbody>{v.rows.map(row)}</tbody>
        )}
      </table>
    </div>
  );
}

function Columns({ id, v, by, onError }: { id: string; v: EmbeddedView; by: TableField; onError: OnError }) {
  const known = by.type === "choice" ? (by.options ?? []) : v.people;
  const at = (r: EmbeddedView["rows"][number]) => {
    const value = String(r.data[by.id] ?? "");
    return !value || known.some((k) => k.id === value) ? value : "former";
  };
  // Only columns with something in them, except for choices, where an empty one says something.
  const columns = [{ id: "", name: `No ${by.name.toLowerCase()}` }, ...known, { id: "former", name: "Former member" }].map((c) => ({ ...c, rows: v.rows.filter((r) => at(r) === c.id) })).filter((c) => c.rows.length || (by.type === "choice" && c.id && c.id !== "former"));
  const rest = shownFields(v.fields, v.config).filter((f) => f.id !== by.id);
  return (
    <div className="board" role="region" aria-label={`By ${by.name.toLowerCase()}`} tabIndex={0}>
      {columns.map((c) => (
        <div key={c.id} className="board__col">
          <p className="board__name">
            {c.name} <span className="count">{c.rows.length}</span>
          </p>
          <ul>
            {c.rows.map((r) => (
              <li key={r.id}>
                <RowLink databaseId={id} rowId={r.id}>
                  {titled(r.name)}
                </RowLink>{" "}
                <Written on={r.written} />
                <Card facts={factsOf(r, rest, v.config)} row={r} refs={v.refs} people={v.people} />
                {v.canEdit && <Cell databaseId={id} rowId={r.id} field={by} value={r.data[by.id]} refs={v.refs} people={v.people} label={`${by.name}, ${titled(r.name)}`} onError={onError} />}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
