"use client";

import type { TaskGroup } from "@platform/team/tasks";
import { useOptimistic, useState, useTransition, type ReactNode } from "react";
import { reach } from "@/components/forms";
import { placeTask } from "./actions";

export interface Orderly {
  id: string;
  title: string;
  /** The heading it's under. */
  at: string;
  /** Finished ones stay at the end, in the order they were finished. */
  fixed: boolean;
  row: ReactNode;
}

function put(all: Orderly[], id: string, before: string | null, at: string): Orderly[] {
  const it = all.find((x) => x.id === id);
  if (!it) return all;
  const rest = all.filter((x) => x.id !== id);
  const found = rest.findIndex((x) => x.id === before);
  // It's shown under its heading, so among all of them last is always right.
  const i = found < 0 ? rest.length : found;
  return [...rest.slice(0, i), { ...it, at }, ...rest.slice(i)];
}

/** Tasks in the order people put them. They can be dragged, also under another heading, or moved with the buttons on each. */
export function OwnOrder({ items, headings, group, canEdit }: { items: Orderly[]; headings: { key: string; label: string }[]; group: TaskGroup; canEdit: boolean }) {
  const [shown, moved] = useOptimistic(items, (all: Orderly[], m: { id: string; before: string | null; at: string }) => put(all, m.id, m.before, m.at));
  const [, start] = useTransition();
  /** What a dragged task would go before, or the heading it would go last under. */
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const move = (id: string, before: string | null, at: string) => {
    const it = shown.find((x) => x.id === id);
    if (!it || id === before) return;
    start(async () => {
      moved({ id, before, at });
      // Always with its heading: an earlier move that put it there may still fail.
      setError((await reach(() => placeTask(id, before, group, at)))?.error);
    });
  };
  const target = (key: string, before: string | null, at: string) =>
    canEdit
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes("text/x-task")) return;
            e.preventDefault();
            e.stopPropagation();
            setOver(key);
          },
          onDragLeave: () => setOver((o) => (o === key ? null : o)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            setOver(null);
            move(e.dataTransfer.getData("text/x-task"), before, at);
          },
        }
      : {};
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {headings.map((h) => {
        const under = shown.filter((x) => x.at === h.key);
        const loose = under.filter((x) => !x.fixed);
        const own = [...loose, ...under.filter((x) => x.fixed)];
        const list = (
          <ul className="rows">
            {own.map((x) => {
              const i = loose.indexOf(x);
              const step = (label: string, sign: string, before: string | null, off: boolean) => (
                <button type="button" className="quiet" aria-label={`${label}: ${x.title}`} title={label} disabled={off} onClick={() => move(x.id, before, h.key)}>
                  {sign}
                </button>
              );
              const free = canEdit && !x.fixed;
              return (
                <li key={x.id} data-row className={over === x.id ? "row is-before" : "row"} draggable={free} onDragStart={(e) => e.dataTransfer.setData("text/x-task", x.id)} {...(x.fixed ? {} : target(x.id, x.id, h.key))}>
                  {x.row}
                  {free && step("Move up", "↑", loose[i - 1]?.id ?? null, i === 0)}
                  {free && step("Move down", "↓", loose[i + 2]?.id ?? null, i === loose.length - 1)}
                </li>
              );
            })}
          </ul>
        );
        const end = `end:${h.key}`;
        const className = over === end ? "is-over" : undefined;
        if (group === "none") return <div key={h.key} className={className} {...target(end, null, h.key)}>{list}</div>;
        return (
          <section key={h.key} className={`group ${className ?? ""}`} aria-labelledby={`group-${h.key}`} {...target(end, null, h.key)}>
            <h2 id={`group-${h.key}`}>
              {h.label} <span className="count">{own.length}</span>
            </h2>
            {own.length ? list : <p className="note">{canEdit ? "Nothing here. Drag a task here to add it." : "Nothing here."}</p>}
          </section>
        );
      })}
    </>
  );
}
