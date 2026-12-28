"use client";

import type { RowView } from "@platform/team/server";
import { useOptimistic, useState, useTransition, type KeyboardEvent } from "react";
import { reach } from "@/components/forms";
import { addDays } from "@/lib/dates";
import { moveDays } from "./actions";

const KEYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Rows placed by their dates, that show where they were moved to before the server has said so. */
export function useDays(databaseId: string, rows: RowView[], dateBy: string, endBy: string | undefined) {
  const [shown, moved] = useOptimistic(rows, (all: RowView[], m: { id: string; days: number; end: boolean }) =>
    all.map((r) => {
      if (r.id !== m.id) return r;
      const data = { ...r.data };
      if (m.end) {
        const from = String(data[dateBy] ?? data[endBy!]);
        const now = String(data[endBy!] ?? from);
        const to = addDays(now < from ? from : now, m.days);
        data[endBy!] = data[dateBy] !== undefined && to < from ? from : to;
      } else for (const f of [dateBy, ...(endBy ? [endBy] : [])]) if (data[f] !== undefined) data[f] = addDays(String(data[f]), m.days);
      return { ...r, data };
    }),
  );
  const [, start] = useTransition();
  const [error, setError] = useState<string>();
  const move = (id: string, days: number, end = false) => {
    if (!days) return;
    start(async () => {
      moved({ id, days, end });
      setError((await reach(() => moveDays(databaseId, id, { dateBy, endBy, days, end })))?.error);
    });
  };
  /** Shift with an arrow moves the row that has the focus. */
  const onKeyDown = (id: string, weeks: boolean) => (e: KeyboardEvent) => {
    const days = KEYS[e.key];
    if (!e.shiftKey || !days || (!weeks && Math.abs(days) > 1)) return;
    e.preventDefault();
    move(id, days, !weeks && e.altKey && !!endBy);
  };
  return { shown, move, onKeyDown, error };
}
