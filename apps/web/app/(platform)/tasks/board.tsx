"use client";

import { PRIORITIES, type TaskStatus } from "@platform/team/model";
import { formatRepeatRule, type TaskGroup } from "@platform/team/tasks";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { useOptimistic, useState, useTransition } from "react";
import { dayLabel } from "@/lib/dates";
import { moveToGroup } from "./actions";

export interface Card {
  id: string;
  ref: string;
  title: string;
  isPrivate: boolean;
  /** The column it's in. */
  at: string;
  status: TaskStatus;
  done: boolean;
  priority: number;
  dueOn: string | null;
  /** As it's read, on this person's clock. */
  dueTime: string | null;
  labels: string[];
  late: boolean;
  assigneeName: string | null;
  projectName: string | null;
  repeatRule: string | null;
  subtaskTotal: number;
  subtaskDone: number;
}

/** Tasks in columns. Cards can be dragged, or moved with the menu on each one, which changes what the columns go by. */
export function Board({ cards, columns, group, canEdit }: { cards: Card[]; columns: { key: string; label: string }[]; group: TaskGroup; canEdit: boolean }) {
  const [shown, moved] = useOptimistic(cards, (all: Card[], m: { id: string; to: string }) => all.map((c) => (c.id === m.id ? { ...c, at: m.to } : c)));
  const [, start] = useTransition();
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const move = (id: string, to: string) => {
    const card = shown.find((c) => c.id === id);
    if (!card || card.at === to) return;
    start(async () => {
      moved({ id, to });
      setError((await reach(() => moveToGroup(id, group, to)))?.error);
    });
  };
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="board">
        {columns.map((col) => {
          const own = shown.filter((c) => c.at === col.key);
          return (
            <section
              key={col.key}
              aria-labelledby={`col-${col.key}`}
              className={over === col.key ? "board__col is-over" : "board__col"}
              onDragOver={(e) => {
                if (!canEdit) return;
                e.preventDefault();
                setOver(col.key);
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                move(e.dataTransfer.getData("text/x-task"), col.key);
              }}
            >
              <h2 id={`col-${col.key}`}>
                {group === "status" && <span className={`mark mark--${col.key}`} aria-hidden="true" />} {col.label} <span className="count">{own.length}</span>
              </h2>
              <ul>
                {own.map((c) => (
                  <li key={c.id} data-row draggable={canEdit} onDragStart={(e) => e.dataTransfer.setData("text/x-task", c.id)}>
                    {group !== "status" && <span className={`mark mark--${c.status}`} aria-hidden="true" />}{" "}
                    <Link href={`/tasks/${c.id}`} draggable={false} className={c.done && group !== "status" ? "is-done" : undefined}>
                      {c.title}
                    </Link>
                    <p className="card__meta">
                      <span>{c.ref}</span>
                      {c.priority > 0 && group !== "priority" && <span className={c.priority === 3 ? "is-urgent" : undefined}>{PRIORITIES[c.priority]}</span>}
                      {c.dueOn && <span className={c.late ? "is-late" : undefined}>{c.late ? "Overdue " : "Due "}{dayLabel(c.dueOn)}{c.dueTime && ` ${c.dueTime}`}</span>}
                      {c.repeatRule && <span title={formatRepeatRule(c.repeatRule)}>↻ {formatRepeatRule(c.repeatRule)}</span>}
                      {c.subtaskTotal > 0 && <span title="Subtasks">☑ {c.subtaskDone}/{c.subtaskTotal}</span>}
                      {c.labels.map((l) => (
                        <span key={l} className="tasklabel">
                          {l}
                        </span>
                      ))}
                      {c.isPrivate && <span>only you</span>}
                      {c.projectName && group !== "project" && <span>{c.projectName}</span>}
                      {group !== "assignee" && <span>{c.assigneeName ?? "Nobody"}</span>}
                    </p>
                    {canEdit && (
                      <select aria-label={`Move ${c.title}`} value={c.at} onChange={(e) => move(c.id, e.target.value)}>
                        {columns.map((x) => (
                          <option key={x.key} value={x.key}>
                            {x.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
