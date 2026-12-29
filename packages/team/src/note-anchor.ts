/**
 * Which part of a note a comment is about. Every character in a Yjs text has an
 * identity that stays with it, so the characters chosen are what's kept: they're
 * found again wherever edits elsewhere have moved them, and once they've all been
 * deleted, nothing written since is mistaken for them. No DOM or Node here.
 */
import { ContentString, type Item, type Text } from "yjs";

/** Characters one client typed in a row: who, the first one's number, and how many. */
export type AnchorRun = [client: number, clock: number, length: number];
export interface NoteAnchor {
  runs: AnchorRun[];
  /** What it said when the comment was made. */
  quote: string;
}
export interface Span {
  from: number;
  to: number;
}
/** The most text one comment can be about. */
export const ANCHOR_TEXT = 2000;
const MOST_RUNS = ANCHOR_TEXT;

/** Goes through what's in a text now, with where each piece starts. */
function* pieces(text: Text): Generator<{ at: number; item: Item }> {
  let at = 0;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    yield { at, item };
    at += item.length;
  }
}

/** Null when there's nothing but space between the two, or too much. */
export function makeAnchor(text: Text, from: number, to: number): NoteAnchor | null {
  const whole = text.toString();
  while (from < to && /\s/.test(whole[from]!)) from++;
  while (to > from && /\s/.test(whole[to - 1]!)) to--;
  if (from >= to || to - from > ANCHOR_TEXT) return null;
  const runs: AnchorRun[] = [];
  for (const { at, item } of pieces(text)) {
    if (at >= to) break;
    const start = Math.max(from, at);
    const end = Math.min(to, at + item.length);
    if (start >= end) continue;
    const clock = item.id.clock + start - at;
    const last = runs.at(-1);
    if (last && last[0] === item.id.client && last[1] + last[2] === clock) last[2] += end - start;
    else runs.push([item.id.client, clock, end - start]);
  }
  return { runs, quote: whole.slice(from, to) };
}

/** Where it is now, or null once none of what it was about is left. */
export function findAnchor(text: Text, anchor: NoteAnchor): Span | null {
  const by = new Map<number, AnchorRun[]>();
  for (const r of anchor.runs) by.set(r[0], [...(by.get(r[0]) ?? []), r]);
  let from = -1;
  let to = -1;
  let says = false;
  for (const { at, item } of pieces(text)) {
    for (const [, clock, length] of by.get(item.id.client) ?? []) {
      const start = Math.max(clock, item.id.clock) - item.id.clock;
      const end = Math.min(clock + length, item.id.clock + item.length) - item.id.clock;
      if (start >= end) continue;
      if (from < 0 || at + start < from) from = at + start;
      to = Math.max(to, at + end);
      // A space or a line break left behind isn't what it was about.
      says ||= !(item.content instanceof ContentString) || /\S/.test(item.content.str.slice(start, end));
    }
  }
  return says ? { from, to } : null;
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Reads one that came from a browser. Null when it isn't one. */
export function readAnchor(value: unknown): NoteAnchor | null {
  const v = value as Partial<NoteAnchor> | null;
  if (typeof v !== "object" || !v || typeof v.quote !== "string" || !v.quote.trim() || v.quote.length > ANCHOR_TEXT) return null;
  if (!Array.isArray(v.runs) || !v.runs.length || v.runs.length > MOST_RUNS) return null;
  if (!v.runs.every((r) => Array.isArray(r) && r.length === 3 && r.every(count) && r[2] > 0)) return null;
  if (v.runs.reduce((n, r) => n + r[2], 0) > ANCHOR_TEXT) return null;
  return { runs: v.runs.map(([a, b, c]) => [a, b, c]), quote: v.quote };
}
