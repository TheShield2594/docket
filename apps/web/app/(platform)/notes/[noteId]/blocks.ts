/** Tables and toggles in the note editor. What's edited is always the Markdown itself. */
import { codeFolding, foldEffect, foldedRanges, unfoldEffect } from "@codemirror/language";
import { Prec, type EditorState, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { cellSpans, readTable } from "@platform/team/text";

/** The first and last line of the table a line is in. */
export function tableAround(doc: Text, line: number): { first: number; last: number } | null {
  const has = (n: number) => n >= 1 && n <= doc.lines && doc.line(n).text.includes("|");
  if (!has(line)) return null;
  let first = line;
  let last = line;
  while (has(first - 1)) first--;
  while (has(last + 1)) last++;
  return first < last && readTable(doc.line(first).text, doc.line(first + 1).text) ? { first, last } : null;
}

/** Goes to the next cell of a table, or the one before. After the last cell comes a new row. */
export function moveCell(v: EditorView, by: 1 | -1): boolean {
  if (v.state.readOnly) return false;
  const { doc, selection } = v.state;
  const here = doc.lineAt(selection.main.head);
  const table = tableAround(doc, here.number);
  if (!table) return false;
  const cells: { from: number; to: number }[] = [];
  for (let n = table.first; n <= table.last; n++) {
    if (n === table.first + 1) continue;
    const line = doc.line(n);
    cells.push(...cellSpans(line.text).map((c) => ({ from: line.from + c.from, to: line.from + c.to })));
  }
  const head = selection.main.head;
  const next = by === 1 ? cells.find((c) => c.from > head) : cells.filter((c) => c.to < Math.min(head, selection.main.from)).at(-1);
  if (next) {
    v.dispatch({ selection: { anchor: next.from, head: next.to }, scrollIntoView: true });
    return true;
  }
  if (by === -1) return true;
  const end = doc.line(table.last).to;
  const columns = cellSpans(doc.line(table.first).text).length;
  v.dispatch({ changes: { from: end, insert: `\n|${"  |".repeat(columns)}` }, selection: { anchor: end + 3 }, scrollIntoView: true });
  return true;
}
const tableKeys = Prec.high(
  keymap.of([
    { key: "Tab", run: (v) => moveCell(v, 1) },
    { key: "Shift-Tab", run: (v) => moveCell(v, -1) },
  ]),
);

const TOGGLE = /^((?:>\s?)+)\[!toggle\]/i;
const deep = (line: string): number => /^(?:>\s?)*/.exec(line)![0].replace(/\s/g, "").length;

/** What a toggle starting on this line would hide: from the end of the line to the end of what's in it. */
export function toggleBody(doc: Text, line: number): { from: number; to: number } | null {
  const m = TOGGLE.exec(doc.line(line).text);
  if (!m) return null;
  const depth = deep(m[1]!);
  let last = line;
  while (last < doc.lines && deep(doc.line(last + 1).text) >= depth) last++;
  return last > line ? { from: doc.line(line).to, to: doc.line(last).to } : null;
}
function foldedAt(state: EditorState, from: number): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  foldedRanges(state).between(from, from, (a, b) => {
    if (a === from) found = { from: a, to: b };
  });
  return found;
}

class FoldButton extends WidgetType {
  constructor(readonly folded: boolean) {
    super();
  }
  override eq(o: FoldButton) {
    return o.folded === this.folded;
  }
  toDOM(view: EditorView) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "editor__fold";
    b.textContent = this.folded ? "▸" : "▾";
    b.setAttribute("aria-label", this.folded ? "Open this toggle" : "Close this toggle");
    b.setAttribute("aria-expanded", String(!this.folded));
    // Pressing it mustn't move the cursor.
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      const { doc } = view.state;
      const range = toggleBody(doc, doc.lineAt(view.posAtDOM(b)).number);
      const now = range && foldedAt(view.state, range.from);
      if (now) view.dispatch({ effects: unfoldEffect.of(now) });
      else if (range) view.dispatch({ effects: foldEffect.of(range) });
    };
    return b;
  }
  override ignoreEvent() {
    return true;
  }
}
const foldButtons = ViewPlugin.fromClass(
  class {
    set: DecorationSet;
    constructor(view: EditorView) {
      this.set = this.find(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || foldedRanges(u.state) !== foldedRanges(u.startState)) this.set = this.find(u.view);
    }
    find(view: EditorView): DecorationSet {
      const { doc } = view.state;
      const all: Range<Decoration>[] = [];
      let seen = 0;
      for (const { from, to } of view.visibleRanges)
        for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
          if (n <= seen) continue;
          seen = n;
          const range = doc.line(n).text.startsWith(">") ? toggleBody(doc, n) : null;
          if (range) all.push(Decoration.widget({ widget: new FoldButton(!!foldedAt(view.state, range.from)), side: -1 }).range(doc.line(n).from));
        }
      return Decoration.set(all);
    }
  },
  { decorations: (p) => p.set },
);

export const blocks: Extension = [tableKeys, codeFolding(), foldButtons];
