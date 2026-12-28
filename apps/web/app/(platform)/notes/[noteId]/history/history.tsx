"use client";

import { diffText, type Piece } from "@platform/team/diff";
import { useEffect, useMemo, useRef, useState } from "react";
import { DatabaseEmbed } from "@/components/database-embed";
import { ActionButton } from "@/components/forms";
import { Rich } from "@/components/rich";

export interface Point {
  /** Null for how it is now. */
  id: string | null;
  when: string;
  who: string;
}
type Show = "before" | "now" | "text";
const SHOW: [Show, string][] = [["before", "What changed"], ["now", "Compared with now"], ["text", "How it looked"]];

/** What the versions said, read as they're needed and remembered: they never change. */
function useTexts(url: string, wanted: (string | null)[]) {
  const [texts, setTexts] = useState<ReadonlyMap<string, string | null>>(new Map());
  const asked = useRef(new Set<string>());
  const key = wanted.filter(Boolean).join(" ");
  useEffect(() => {
    // Dragging the slider passes over many: only read where it rests.
    const t = setTimeout(() => {
      for (const id of key.split(" ").filter((x) => x && !asked.current.has(x))) {
        asked.current.add(id);
        void fetch(`${url}/${id}`)
          .then((res) => (res.ok ? res.text() : null), () => null)
          .then((text) => {
            if (text === null) asked.current.delete(id);
            setTexts((was) => new Map(was).set(id, text));
          });
      }
    }, 80);
    return () => clearTimeout(t);
  }, [url, key]);
  return texts;
}

export function History({ url, points, now, start, restore, copy }: { /** Where the versions are read from. */ url: string; /** Oldest first, ending with how it is now. */ points: Point[]; now: string; start: string | undefined; /** Puts one back. */ restore?: ((version: string) => Promise<{ error?: string }>) | undefined; /** Starts something new from one. */ copy?: ((version?: string) => Promise<{ error?: string }>) | undefined }) {
  // By version, not by place: a new version can be kept while this is open.
  const [at, setAt] = useState<string | null>(points.find((p) => p.id === start)?.id ?? points.at(-2)!.id);
  const [show, setShow] = useState<Show>("before");
  const i = Math.max(0, points.findIndex((p) => p.id === at));
  const point = points[i]!;
  const before = points[i - 1];
  const texts = useTexts(url, [point.id, before?.id ?? null]);
  const textOf = (p: Point) => (p.id === null ? now : texts.get(p.id));
  const text = textOf(point);
  const other = show === "now" ? now : before ? textOf(before) : "";
  const pieces = useMemo(() => (show === "text" || text == null || other == null ? null : show === "now" ? diffText(text, other) : diffText(other, text)), [show, text, other]);
  const go = (n: number) => setAt(points[Math.min(points.length - 1, Math.max(0, n))]!.id);
  return (
    <>
      <div className="scrub">
        <button type="button" aria-label="Earlier version" disabled={i === 0} onClick={() => go(i - 1)}>
          ←
        </button>
        <input type="range" min={0} max={points.length - 1} value={i} onChange={(e) => go(Number(e.target.value))} aria-label="Version" aria-valuetext={`${point.when}, ${point.who}, ${i + 1} of ${points.length}`} />
        <button type="button" aria-label="Later version" disabled={i === points.length - 1} onClick={() => go(i + 1)}>
          →
        </button>
      </div>
      <p className="scrub__when" aria-live="polite">
        <strong>{point.id === null ? "Now" : point.when}</strong>{" "}
        <span className="note">
          {point.id === null ? `last changed ${point.when} by ${point.who}` : `after ${point.who}'s edits`}. {i + 1} of {points.length}
        </span>
      </p>
      <div className="editor__bar">
        <div className="tabs" role="group" aria-label="Show">
          {SHOW.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}>
              {label}
            </button>
          ))}
        </div>
        <span className="inline">
          {copy && <ActionButton action={copy.bind(null, point.id ?? undefined)}>Duplicate as a new note</ActionButton>}
          {restore && point.id !== null && <ActionButton action={restore.bind(null, point.id)}>Put this version back</ActionButton>}
        </span>
      </div>
      {text === null || other === null ? (
        <p className="form-error" role="alert">
          That version couldn&apos;t be loaded. Check your connection, move to another version and back to try again.
        </p>
      ) : text === undefined || other === undefined ? (
        <p className="note">Loading…</p>
      ) : show === "text" ? (
        text.trim() ? <Rich text={text} base={1} embed={(e) => <DatabaseEmbed {...e} />} /> : <p className="note">It was empty.</p>
      ) : (
        <Changes pieces={pieces!} none={show === "now" ? "This is what it says now." : "Nothing changed in the text."} />
      )}
    </>
  );
}

const AROUND = 3;
/** Unchanged text far from any change, cut down to the lines next to one. */
function shorten(text: string, isFirst: boolean, isLast: boolean): { head: string; hidden: number; tail: string } {
  const lines = text.split("\n");
  const head = isFirst ? 0 : AROUND;
  const tail = isLast ? 0 : AROUND;
  if (lines.length <= head + tail + 3) return { head: text, hidden: 0, tail: "" };
  return { head: lines.slice(0, head).join("\n"), hidden: lines.length - head - tail, tail: lines.slice(lines.length - tail).join("\n") };
}

function Changes({ pieces, none }: { pieces: Piece[]; none: string }) {
  if (pieces.every((p) => p.type === "same")) return <p className="note">{none}</p>;
  return (
    <div className="diff">
      {pieces.map((p, i) => {
        if (p.type === "removed")
          return (
            <del key={i}>
              <span className="sr-only">Removed: </span>
              {p.text}
            </del>
          );
        if (p.type === "added")
          return (
            <ins key={i}>
              <span className="sr-only">Added: </span>
              {p.text}
            </ins>
          );
        const { head, hidden, tail } = shorten(p.text, i === 0, i === pieces.length - 1);
        return (
          <span key={i}>
            {head}
            {hidden > 0 && <span className="diff__gap">{hidden} lines the same</span>}
            {tail}
          </span>
        );
      })}
    </div>
  );
}
