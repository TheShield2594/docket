/** What changed between two texts: by line first, then by word inside the lines that changed. */
export interface Piece {
  type: "same" | "added" | "removed";
  text: string;
}

/** Past this many differences the rest counts as replaced. Finding the fewest would take too long to be worth it. */
const MOST_EDITS = 1500;

/** Myers' algorithm: the fewest pieces to take out and put in. */
function compare(a: string[], b: string[]): Piece[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const middle: Piece[] = [];
  const steps = shortest(x, y);
  if (!steps) middle.push({ type: "removed", text: x.join("") }, { type: "added", text: y.join("") });
  else middle.push(...steps);
  return join([{ type: "same", text: a.slice(0, start).join("") }, ...middle, { type: "same", text: a.slice(a.length - end).join("") }]);
}

function shortest(a: string[], b: string[]): Piece[] | null {
  if (!a.length || !b.length) return [...a.map((text) => ({ type: "removed" as const, text })), ...b.map((text) => ({ type: "added" as const, text }))];
  const most = Math.min(MOST_EDITS, a.length + b.length);
  // `far[k]` is how far along `a` the best path on diagonal k (x - y) has got. One copy is kept for each step, to walk back.
  let far = new Map<number, number>([[1, 0]]);
  const trail: Map<number, number>[] = [];
  for (let d = 0; d <= most; d++) {
    trail.push(far);
    const next = new Map<number, number>();
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (far.get(k - 1) ?? -1) < (far.get(k + 1) ?? -1));
      let x = down ? far.get(k + 1)! : far.get(k - 1)! + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      next.set(k, x);
      if (x >= a.length && x - k >= b.length) return walkBack(a, b, trail);
    }
    far = next;
  }
  return null;
}

function walkBack(a: string[], b: string[], trail: Map<number, number>[]): Piece[] {
  const out: Piece[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trail.length - 1; d >= 0; d--) {
    const far = trail[d]!;
    const k = x - y;
    const down = k === -d || (k !== d && (far.get(k - 1) ?? -1) < (far.get(k + 1) ?? -1));
    const fromX = d === 0 ? 0 : down ? far.get(k + 1)! : far.get(k - 1)!;
    const fromY = d === 0 ? 0 : fromX - (down ? k + 1 : k - 1);
    while (x > fromX && y > fromY && a[x - 1] === b[y - 1]) {
      out.push({ type: "same", text: a[--x]! });
      y--;
    }
    if (d === 0) break;
    if (down) out.push({ type: "added", text: b[--y]! });
    else out.push({ type: "removed", text: a[--x]! });
  }
  return out.reverse();
}

/** Neighbours of one kind together, and what went before what came in its place. */
function join(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed) out.push({ type: "removed", text: removed });
    if (added) out.push({ type: "added", text: added });
    removed = added = "";
  };
  for (const p of pieces) {
    if (!p.text) continue;
    if (p.type === "removed") removed += p.text;
    else if (p.type === "added") added += p.text;
    else {
      flush();
      const last = out.at(-1);
      if (last?.type === "same") last.text += p.text;
      else out.push({ ...p });
    }
  }
  flush();
  return out;
}

const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const words = (s: string) => s.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

export function diffText(before: string, after: string): Piece[] {
  const rough = compare(lines(before), lines(after));
  const out: Piece[] = [];
  for (let i = 0; i < rough.length; i++) {
    const p = rough[i]!;
    const next = rough[i + 1];
    if (p.type !== "removed" || next?.type !== "added") {
      out.push(p);
      continue;
    }
    i++;
    const fine = compare(words(p.text), words(next.text));
    // Two lines with little in common read better as one replacing the other than as confetti.
    const kept = fine.reduce((n, x) => n + (x.type === "same" ? x.text.trim().length : 0), 0);
    out.push(...(kept * 3 >= Math.min(p.text.length, next.text.length) ? fine : [p, next]));
  }
  return join(out);
}
