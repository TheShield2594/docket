"use client";

import { PRIORITIES, TASK_STATUS_LABEL, type TaskStatus } from "@platform/team/model";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { useOptimistic, useState, useTransition } from "react";
import { dayLabel } from "@/lib/dates";
import { moveTask } from "./actions";

export interface Card {
  id: string;
  ref: string;
  title: string;
  status: TaskStatus;
  priority: number;
  dueOn: string | null;
  late: boolean;
  assigneeName: string | null;
}

/** Tasks in columns. Cards can be dragged, or moved with the menu on each one. */
export function Board({ cards, columns, canEdit }: { cards: Card[]; columns: TaskStatus[]; canEdit: boolean }) {
  const [shown, moved] = useOptimistic(cards, (all: Card[], m: { id: string; to: TaskStatus }) => all.map((c) => (c.id === m.id ? { ...c, status: m.to } : c)));
  const [, start] = useTransition();
  const [over, setOver] = useState<TaskStatus | null>(null);
  const [error, setError] = useState<string>();
  const move = (id: string, to: TaskStatus) => {
    if (shown.find((c) => c.id === id)?.status === to) return;
    start(async () => {
      moved({ id, to });
      setError((await reach(() => moveTask(id, to)))?.error);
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
          const own = shown.filter((c) => c.status === col);
          return (
            <section
              key={col}
              aria-labelledby={`col-${col}`}
              className={over === col ? "board__col is-over" : "board__col"}
              onDragOver={(e) => {
                if (!canEdit) return;
                e.preventDefault();
                setOver(col);
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                move(e.dataTransfer.getData("text/x-task"), col);
              }}
            >
              <h2 id={`col-${col}`}>
                <span className={`mark mark--${col}`} aria-hidden="true" /> {TASK_STATUS_LABEL[col]} <span className="count">{own.length}</span>
              </h2>
              <ul>
                {own.map((c) => (
                  <li key={c.id} data-row draggable={canEdit} onDragStart={(e) => e.dataTransfer.setData("text/x-task", c.id)}>
                    <Link href={`/tasks/${c.id}`} draggable={false}>
                      {c.title}
                    </Link>
                    <p className="card__meta">
                      <span>{c.ref}</span>
                      {c.priority > 0 && <span className={c.priority === 3 ? "is-urgent" : undefined}>{PRIORITIES[c.priority]}</span>}
                      {c.dueOn && <span className={c.late ? "is-late" : undefined}>{c.late ? "Overdue " : "Due "}{dayLabel(c.dueOn)}</span>}
                      <span>{c.assigneeName ?? "Nobody"}</span>
                    </p>
                    {canEdit && (
                      <select aria-label={`Move ${c.title}`} value={c.status} onChange={(e) => move(c.id, e.target.value as TaskStatus)}>
                        {columns.map((s) => (
                          <option key={s} value={s}>
                            {TASK_STATUS_LABEL[s]}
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
