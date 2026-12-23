"use client";

import { CANVAS_LIMITS } from "@platform/team/canvas";
import { kindLabel, type EntityRef } from "@platform/team/model";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { searchAll } from "@/components/mention-input";

/** A text box for words someone else may be changing too: their edits come in without moving the cursor. */
export function SharedText({ value, onText, ...rest }: Omit<ComponentProps<"textarea">, "value" | "defaultValue" | "onChange"> & { value: string; onText: (v: string) => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const first = useRef(value);
  useLayoutEffect(() => {
    const el = box.current!;
    const was = el.value;
    if (was === value) return;
    let same = 0;
    while (same < was.length && was[same] === value[same]) same++;
    const move = (at: number) => (at > same ? Math.max(same, at + value.length - was.length) : at);
    const [a, b] = [move(el.selectionStart), move(el.selectionEnd)];
    el.value = value;
    if (document.activeElement === el) el.setSelectionRange(a, b);
  }, [value]);
  return <textarea {...rest} ref={box} defaultValue={first.current} maxLength={CANVAS_LIMITS.text} onChange={(e) => onText(e.target.value)} />;
}

/** Finds something to show as a card. */
export function CardPicker({ onPick, autoFocus }: { onPick: (e: EntityRef) => void; autoFocus?: boolean }) {
  const id = useId();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<EntityRef[]>([]);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!q.trim()) return setFound([]);
    const stop = new AbortController();
    const t = setTimeout(() => {
      searchAll(q, stop.signal)
        .then((r) => setFound(r.filter((e) => e.kind !== "user").slice(0, 8)))
        .catch(() => {});
    }, 150);
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [q]);
  return (
    <div className="picker">
      <label htmlFor={id}>Card for a task, note, mail, event…</label>
      <input ref={box} id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" autoFocus={autoFocus} />
      <span className="sr-only" role="status">
        {q.trim() && `${found.length} found`}
      </span>
      {found.length > 0 && (
        <ul>
          {found.map((e) => (
            <li key={`${e.kind}:${e.id}`}>
              <button
                type="button"
                onClick={() => {
                  setQ("");
                  box.current?.focus();
                  onPick(e);
                }}
              >
                <span className="kind">{kindLabel(e.kind)}</span> {e.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
