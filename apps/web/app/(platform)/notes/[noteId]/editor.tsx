"use client";

import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownKeymap } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, Prec, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, MatchDecorator, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { kindLabel, TASK_STATUS_LABEL, type EntityRef } from "@platform/team/model";
import { ANCHOR_TEXT, findAnchor, makeAnchor, type NoteAnchor } from "@platform/team/note-anchor";
import { embedToken, extractOutline, findMentions, mentionToken, readEmbed, shorten, type Embed } from "@platform/team/text";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { SHOW_ANCHOR } from "@/components/comment";
import { DatabaseEmbed } from "@/components/database-embed";
import { searchAll } from "@/components/mention-input";
import { currentRefs, useRefs } from "@/components/refs";
import { PickFiles } from "@/components/upload";
import { findPulls, pullClass, readPull } from "@platform/team/pulls";
import { colourOf } from "@/lib/colours";
import { DocSync, STATE, type SyncState } from "@/lib/doc-sync";
import { embedFrom } from "@/lib/embed";
import { sendFile, uploadUrl } from "@/lib/send-file";
import { giveSelection, selectedText } from "@/lib/selection";
import { Rich } from "@/components/rich";
import { moveTask } from "../../tasks/actions";
import { taskFromLine } from "../actions";
import { blocks } from "./blocks";
import { chooseDatabases, PickDatabase } from "./pick-database";

class Chip extends WidgetType {
  constructor(
    readonly label: string,
    readonly kind: string,
    readonly id: string,
    /** For a checklist line that is a task: the task as it is now, once that's known. */
    readonly task?: EntityRef | undefined,
    readonly canEdit = false,
    readonly icon?: string | undefined,
  ) {
    super();
  }
  override eq(o: Chip) {
    return o.label === this.label && o.id === this.id && o.kind === this.kind && o.icon === this.icon && o.task?.status === this.task?.status;
  }
  toDOM() {
    const chip = this.link();
    if (!this.task?.status) return chip;
    const line = document.createElement("span");
    line.className = this.task.done ? "task-line is-done" : "task-line";
    const mark = document.createElement("button");
    mark.type = "button";
    mark.className = `mark mark--${this.task.status}`;
    mark.disabled = !this.canEdit;
    mark.title = TASK_STATUS_LABEL[this.task.status];
    mark.setAttribute("aria-label", `${this.label}: ${mark.title}. ${this.task.done ? "Reopen" : "Mark as done"}`);
    // The mark follows once the change comes back as a live event.
    mark.onclick = () => {
      mark.disabled = true;
      void moveTask(this.id, this.task!.done ? "todo" : "done")
        .catch(() => {})
        .finally(() => (mark.disabled = false));
    };
    line.append(mark, " ", chip);
    return line;
  }
  link() {
    const a = document.createElement("a");
    a.className = `chip chip--${this.kind === "user" ? "user" : "thing"}`;
    a.href = `/go/${this.kind}/${this.id}`;
    a.textContent = (this.kind === "user" ? "@" : this.icon ? `${this.icon} ` : "") + this.label;
    return a;
  }
  override ignoreEvent() {
    return true;
  }
}
const matcher = new MatchDecorator({
  // A database shown in place is one chip, with the filters written after it. The rows themselves are drawn below the line.
  // With the box before it, if it's a checklist line that is a task: the task's own status takes the box's place.
  regexp: /(?:[-*] \[[ xX]\] (?=@\[[^\]\n]{1,200}\]\(task:)|(?<!\S)!(?=@\[[^\]\n]{1,200}\]\(database:))?@\[([^\]\n]{1,200})\]\(([a-z]{2,16}):([A-Za-z0-9_]{1,64})\)(?:(?<=\(database:\w{1,64}\))\{[^{}\n]*\})?/g,
  decoration: (m, view) => Decoration.replace({ widget: new Chip(m[1]!, m[2]!, m[3]!, m[0].startsWith("@") ? undefined : (currentRefs().get(`task:${m[3]!}`) ?? undefined), !view.state.readOnly, currentRefs().get(`${m[2]!}:${m[3]!}`)?.icon) }),
});
/** Says that what's known about the things mentioned has changed. */
const looked = StateEffect.define<null>();
/** Shows mentions as chips, which the cursor steps over in one go. */
const chips = ViewPlugin.fromClass(
  class {
    set: DecorationSet;
    constructor(view: EditorView) {
      this.set = matcher.createDeco(view);
    }
    update(u: ViewUpdate) {
      this.set = u.transactions.some((t) => t.effects.some((e) => e.is(looked))) ? matcher.createDeco(u.view) : matcher.updateDeco(u, this.set);
    }
  },
  { decorations: (p) => p.set, provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.set ?? Decoration.none) },
);

/** How a pull request is going, after its address. */
class PullState extends WidgetType {
  constructor(readonly it: EntityRef) {
    super();
  }
  override eq(o: PullState) {
    return o.it.detail === this.it.detail && o.it.title === this.it.title;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = pullClass(this.it.pull!);
    el.textContent = this.it.detail ?? "";
    el.title = this.it.title;
    return el;
  }
}
const addresses = new MatchDecorator({
  regexp: /https:\/\/github\.com\/[^\s<>"')\]]*[^\s<>"')\].,;:!?]/g,
  decorate: (add, _from, to, m) => {
    const id = readPull(m[0]);
    const it = id ? currentRefs().get(`pull:${id}`) : null;
    if (it?.pull && it.pull.state !== "unknown") add(to, to, Decoration.widget({ widget: new PullState(it), side: 1 }));
  },
});
const pullStates = ViewPlugin.fromClass(
  class {
    set: DecorationSet;
    constructor(view: EditorView) {
      this.set = addresses.createDeco(view);
    }
    update(u: ViewUpdate) {
      this.set = u.transactions.some((t) => t.effects.some((e) => e.is(looked))) ? addresses.createDeco(u.view) : addresses.updateDeco(u, this.set);
    }
  },
  { decorations: (p) => p.set },
);

/** A discussion about a part of the note. */
export interface Anchored {
  id: string;
  anchor: NoteAnchor;
  /** Not resolved. */
  open: boolean;
}
/** Marks the parts of the note that open discussions are about. */
const marked = StateEffect.define<{ from: number; to: number }[]>();
const about = Decoration.mark({ class: "editor__about", attributes: { title: "Commented on below" } });
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) if (e.is(marked)) set = Decoration.set(e.value.filter((s) => s.to <= tr.newDoc.length).map((s) => about.range(s.from, s.to)), true);
    return set;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Somewhere React can draw a database, inside the editor. */
interface Place {
  key: string;
  el: HTMLElement;
  embed: Embed;
}
/** Draws every database shown in the note under its line. `onPlaces` is told when one comes or goes. */
function databases(onPlaces: (change: (was: Place[]) => Place[]) => void) {
  class Shown extends WidgetType {
    constructor(readonly embed: Embed) {
      super();
    }
    override eq(o: Shown) {
      return o.embed.id === this.embed.id && o.embed.query === this.embed.query;
    }
    toDOM(view: EditorView) {
      const el = document.createElement("div");
      el.className = "editor__embed";
      onPlaces((was) => [...was, { key: String(++made), el, embed: this.embed }]);
      // Rows arrive later and change its height, which the editor has to know for clicks to land right.
      const size = new ResizeObserver(() => view.requestMeasure());
      size.observe(el);
      watching.set(el, size);
      return el;
    }
    override destroy(el: HTMLElement) {
      watching.get(el)?.disconnect();
      onPlaces((was) => was.filter((p) => p.el !== el));
    }
    override ignoreEvent() {
      return true;
    }
  }
  let made = 0;
  const watching = new WeakMap<HTMLElement, ResizeObserver>();
  const find = (doc: Text): DecorationSet => {
    const found = [];
    for (let n = 1; n <= doc.lines; n++) {
      const line = doc.line(n);
      const embed = line.text.includes("](database:") ? readEmbed(line.text) : null;
      if (embed) found.push(Decoration.widget({ widget: new Shown(embed), block: true, side: 1 }).range(line.to));
    }
    return Decoration.set(found);
  };
  // Things that take up lines of their own have to come from the state, not from what's on screen.
  return StateField.define<DecorationSet>({ create: (s) => find(s.doc), update: (set, tr) => (tr.docChanged ? find(tr.newDoc) : set), provide: (f) => EditorView.decorations.from(f) });
}

/** Puts a database on a line of its own where the cursor is. */
function insertEmbed(v: EditorView, embed: Embed) {
  const { main } = v.state.selection;
  const line = v.state.doc.lineAt(main.from);
  const before = v.state.sliceDoc(line.from, main.from).trim() ? "\n" : "";
  const insert = `${before}${embedToken(embed)}\n`;
  v.dispatch({ changes: { from: main.from, to: main.to, insert }, selection: { anchor: main.from + insert.length } });
  v.focus();
}
/** Pasting the address of a database's page shows it, with whatever filters the address has. */
const pasting = EditorView.domEventHandlers({
  paste(e, v) {
    const found = v.state.readOnly ? null : embedFrom(e.clipboardData?.getData("text/plain") ?? "", location.origin);
    const line = v.state.doc.lineAt(v.state.selection.main.from);
    // In the middle of a sentence it's a link.
    if (!found || line.text.trim()) return false;
    e.preventDefault();
    void chooseDatabases()
      .catch(() => [])
      .then((all) => insertEmbed(v, { ...found, label: all.find((d) => d.id === found.id)?.name ?? "Database" }));
    return true;
  },
});

async function mentions(c: CompletionContext): Promise<CompletionResult | null> {
  const m = c.matchBefore(/@[^\s@[\]][^@\n[\]]{0,40}|@/);
  if (!m || (m.from > 0 && /[\p{L}\p{N}]/u.test(c.state.sliceDoc(m.from - 1, m.from)))) return null;
  const found = await searchAll(m.text.slice(1)).catch(() => []);
  return found.length ? { from: m.from, filter: false, options: found.slice(0, 10).map((e) => ({ label: e.title, detail: kindLabel(e.kind), apply: `${mentionToken({ label: e.title, kind: e.kind, id: e.id })} ` })) } : null;
}

/** `/task`, at the start of a line or of a list item. */
const SLASH = /^(\s*)(?:[-*]\s+(?:\[[ xX]\]\s+)?)?\/task(?:\s+|$)/;

interface SlashCommand {
  label: string;
  detail: string;
  apply: (v: EditorView, from: number, to: number) => void;
}
function replaceRange(v: EditorView, from: number, to: number, insert: string, cursorOffset = insert.length) {
  v.dispatch({ changes: { from, to, insert }, selection: { anchor: from + cursorOffset } });
  v.focus();
}
const SLASH_COMMANDS: SlashCommand[] = [
  { label: "/heading 1", detail: "Large heading", apply: (v, from, to) => replaceRange(v, from, to, "# ") },
  { label: "/heading 2", detail: "Medium heading", apply: (v, from, to) => replaceRange(v, from, to, "## ") },
  { label: "/heading 3", detail: "Small heading", apply: (v, from, to) => replaceRange(v, from, to, "### ") },
  { label: "/todo", detail: "Checklist item", apply: (v, from, to) => replaceRange(v, from, to, "- [ ] ") },
  { label: "/bullet", detail: "Bullet list", apply: (v, from, to) => replaceRange(v, from, to, "- ") },
  { label: "/numbered", detail: "Numbered list", apply: (v, from, to) => replaceRange(v, from, to, "1. ") },
  { label: "/quote", detail: "Quote", apply: (v, from, to) => replaceRange(v, from, to, "> ") },
  { label: "/callout", detail: "Callout block", apply: (v, from, to) => replaceRange(v, from, to, "> [!note] ") },
  { label: "/toggle", detail: "A part that opens and closes", apply: (v, from, to) => replaceRange(v, from, to, "> [!toggle] \n> ", 12) },
  { label: "/table", detail: "Table. Tab goes to the next cell", apply: (v, from, to) => replaceRange(v, from, to, "|  |  |\n| --- | --- |\n|  |  |", 2) },
  { label: "/code", detail: "Code block", apply: (v, from, to) => replaceRange(v, from, to, "```\n\n```", 4) },
  { label: "/divider", detail: "Horizontal rule", apply: (v, from, to) => replaceRange(v, from, to, "---\n") },
  { label: "/task", detail: "Turn the line into a task", apply: (v, from, to) => replaceRange(v, from, to, "/task ") },
  {
    label: "/database",
    detail: "Show a database's rows here",
    apply: (v, from, to) => {
      v.dispatch({ changes: { from, to, insert: "" } });
      v.dom.dispatchEvent(new Event("pick-database"));
    },
  },
];
function commands(c: CompletionContext): CompletionResult | null {
  const line = c.state.doc.lineAt(c.pos);
  const before = line.text.slice(0, c.pos - line.from);
  const m = /^\s*(?:[-*]\s+(?:\[[ xX]\]\s+)?)?\/([a-zA-Z0-9 ]*)$/.exec(before);
  if (!m) return null;
  const query = (m[1]! ?? "").trim().toLowerCase();
  const from = c.pos - (m[1]?.length ?? 0) - 1;
  const options = SLASH_COMMANDS.filter((cmd) => {
    if (!query) return true;
    const name = cmd.label.slice(1).toLowerCase();
    const words = name.split(/\s+/);
    return name.includes(query) || words.some((w) => w.startsWith(query)) || (name.startsWith("heading") && /^h[1-3]$/.test(query));
  }).map((cmd) => ({
    label: cmd.label,
    detail: cmd.detail,
    apply: (v: EditorView, _: unknown, a: number, b: number) => {
      if (cmd.label === "/task") return cmd.apply(v, a, b);
      // Block commands replace a list or checkbox prefix too.
      const at = v.state.doc.lineAt(b);
      const indent = /^\s*/.exec(at.text)?.[0].length ?? 0;
      cmd.apply(v, at.from + indent, b);
    },
  }));
  return options.length ? { from, options, filter: false } : null;
}

/** Toolbar formatting acts on the editor's live selection, so Yjs sees ordinary transactions. */
type BlockFormat = "h1" | "h2" | "quote" | "callout" | "checklist";
function applyBlock(v: EditorView, kind: BlockFormat) {
  const { from, to } = v.state.selection.main;
  const first = v.state.doc.lineAt(from).number;
  // A nonempty selection ending at a line start doesn't include that next line.
  const end = to > from && v.state.doc.lineAt(to).from === to ? to - 1 : to;
  const last = v.state.doc.lineAt(end).number;
  const target = kind === "h1" ? "# " : kind === "h2" ? "## " : kind === "quote" ? "> " : kind === "callout" ? "> [!note] " : "- [ ] ";
  const lines = Array.from({ length: last - first + 1 }, (_, i) => v.state.doc.line(first + i));
  const markerLength = (rest: string): number => {
    if (kind === "checklist") return /^- \[[ xX]\] /.exec(rest)?.[0].length ?? 0;
    if (kind === "quote") return /^>\s?(?:\[!(?:note|tip|warning)\]\s*)?/i.exec(rest)?.[0].length ?? 0;
    return rest.startsWith(target) ? target.length : 0;
  };
  const parts = lines.map((line) => {
    const indent = /^(\s*)/.exec(line.text)?.[1] ?? "";
    const rest = line.text.slice(indent.length);
    return { line, indent, rest, marker: markerLength(rest) };
  });
  if (kind === "callout") {
    const isCallout = parts.every((p, i) => (i === 0 ? /^>\s?\[!(?:note|tip|warning)\]\s*/i.test(p.rest) : /^>\s?/.test(p.rest)));
    const changes = parts.map((p, i) => {
      if (isCallout) {
        const prefix = i === 0 ? /^>\s?\[!(?:note|tip|warning)\]\s*/i : /^>\s?/;
        const marker = prefix.exec(p.rest)?.[0].length ?? 0;
        const at = p.line.from + p.indent.length;
        return { from: at, to: at + marker, insert: "" };
      }
      const content = p.rest.replace(/^>\s?(?:\[!(?:note|tip|warning)\]\s*)?/i, "");
      return { from: p.line.from, to: p.line.to, insert: `${p.indent}${i === 0 ? "> [!note] " : "> "}${content}` };
    });
    v.dispatch({ changes });
    v.focus();
    return;
  }
  const allMarked = parts.every((p) => p.marker > 0);
  const changes: { from: number; to?: number; insert?: string }[] = [];
  for (const p of parts) {
    if (allMarked) {
      const at = p.line.from + p.indent.length;
      changes.push({ from: at, to: at + p.marker, insert: "" });
      continue;
    }
    let rest = p.rest.slice(p.marker);
    if (kind === "h1" || kind === "h2") rest = p.rest.replace(/^#{1,6}\s+/, "");
    else if (kind === "quote") rest = p.rest.replace(/^>\s?/, "");
    else if (kind === "checklist") rest = p.rest.replace(/^(?:[-*]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/, "");
    changes.push({ from: p.line.from, to: p.line.to, insert: `${p.indent}${target}${rest}` });
  }
  v.dispatch({ changes });
  v.focus();
}
function wrapInline(v: EditorView, before: string, after = before) {
  const { from, to } = v.state.selection.main;
  const doc = v.state.doc;
  if (from === to) {
    v.dispatch({ changes: { from, insert: `${before}${after}` }, selection: { anchor: from + before.length } });
    v.focus();
    return;
  }
  const selected = doc.sliceString(from, to);
  if (selected.length >= before.length + after.length && selected.startsWith(before) && selected.endsWith(after)) {
    const inner = selected.slice(before.length, selected.length - after.length);
    v.dispatch({ changes: { from, to, insert: inner }, selection: { anchor: from, head: from + inner.length } });
  } else if (from >= before.length && doc.sliceString(from - before.length, from) === before && doc.sliceString(to, to + after.length) === after) {
    v.dispatch({
      changes: [
        { from: from - before.length, to: from, insert: "" },
        { from: to, to: to + after.length, insert: "" },
      ],
      selection: { anchor: from - before.length, head: to - before.length },
    });
  } else {
    v.dispatch({ changes: [{ from, insert: before }, { from: to, insert: after }], selection: { anchor: from + before.length, head: to + before.length } });
  }
  v.focus();
}
function wrapLink(v: EditorView) {
  const { from, to } = v.state.selection.main;
  if (from === to) {
    v.dispatch({ changes: { from, insert: "[]()" }, selection: { anchor: from + 1 } });
  } else {
    const selected = v.state.sliceDoc(from, to);
    if (/^https?:\/\/\S+$/.test(selected)) {
      v.dispatch({ changes: { from, to, insert: `[](${selected})` }, selection: { anchor: from + 1 } });
    } else {
      v.dispatch({ changes: { from, to, insert: `[${selected}]()` }, selection: { anchor: from + selected.length + 3 } });
    }
  }
  v.focus();
}

/** Selects words where they're shown for reading, and goes there. They may be split over several elements, so it's by the start of them. */
function findOnPage(within: HTMLElement, words: string) {
  const start = words.split("\n")[0]!.replace(/^(?:#{1,6}|>|[-*])\s+/, "").replace(/[*`]/g, "").slice(0, 40);
  const walk = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
  let best: Element | null = null;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const at = n.textContent!.indexOf(start);
    if (at >= 0) {
      getSelection()?.setBaseAndExtent(n, at, n, at + start.length);
      best = n.parentElement;
      break;
    }
    const block = n.parentElement!.closest("p, li, h2, h3, h4, h5, h6, td, th, blockquote, summary");
    if (!best && block?.textContent?.includes(start)) best = block;
  }
  for (let d = best?.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true;
  best?.scrollIntoView({ block: "center" });
}

const look = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.heading1, fontSize: "1.5em", fontWeight: "600" },
    { tag: tags.heading2, fontSize: "1.25em", fontWeight: "600" },
    { tag: [tags.heading3, tags.heading4], fontWeight: "600" },
    { tag: tags.strong, fontWeight: "600" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.monospace, fontFamily: "var(--mono)", fontSize: "0.9em" },
    { tag: [tags.processingInstruction, tags.meta, tags.url], color: "var(--muted)" },
    { tag: tags.quote, color: "var(--muted)" },
  ]),
);
/** The words for each kind of thing this edits. */
const WORDS = {
  note: { app: "notes", label: "Note", write: "Write. Markdown works, @ links people and things, / opens headings, lists and blocks, /task makes a task and /database shows one.", read: "You can read this note", empty: "This note is empty.", alone: "Everyone in the workspace can see tasks, but only you can see this note. Make this line a task anyway?" },
  row: { app: "rows", label: "Text of the row", write: "Write something about this row. Markdown works, @ links people and things, and / opens headings, lists and blocks.", read: "You can read this", empty: "Nothing written yet.", alone: "Everyone in the workspace can see tasks, but not everyone can see this row. Make this line a task anyway?" },
} as const;

/** Text that people edit together: a note, or what's written in a row of a database. */
export function NoteEditor({ kind = "note", id, start, user, canEdit, isPrivate, initialText = "", anchors = [] }: { kind?: keyof typeof WORDS; anchors?: Anchored[]; id: string; isPrivate: boolean; start: { seq: number; update: string | null }; user: { id: string; name: string }; canEdit: boolean; initialText?: string }) {
  const words = WORDS[kind];
  const host = useRef<HTMLDivElement>(null);
  const readBody = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  // Only what was loaded first matters: from then on the document keeps itself up to date.
  const first = useRef(start);
  const [state, setState] = useState<{ s: SyncState; message?: string | undefined }>({ s: "saved" });
  const [others, setOthers] = useState<{ name: string; color: string }[]>([]);
  const [reading, setReading] = useState(!canEdit);
  const [text, setText] = useState(initialText);
  const [error, setError] = useState<string>();
  const [places, setPlaces] = useState<Place[]>([]);
  const [picking, setPicking] = useState(false);
  const keys = useMemo(() => [...findMentions(text).flatMap((m) => (m.kind === "task" || m.kind === "note" ? [`${m.kind}:${m.id}`] : [])), ...findPulls(text).map((id) => `pull:${id}`)], [text]);
  const outline = useMemo(() => extractOutline(text), [text]);
  const refs = useRefs(keys);
  useEffect(() => view.current?.dispatch({ effects: looked.of(null) }), [refs]);
  // The editor is made once, and calls whatever this is by then.
  const enter = useRef<(v: EditorView) => boolean>(() => false);

  const body = useRef<Y.Text>(null);
  const discussed = useRef(anchors);
  discussed.current = anchors;
  /** Finds what discussions are about again. Not while the text is changing: the editor and the document agree only once that's done. */
  const mark = useRef(() => {
    const v = view.current;
    const t = body.current;
    if (!v || !t || v.state.doc.length !== t.length) return;
    v.dispatch({ effects: marked.of(discussed.current.flatMap((a) => (a.open ? (findAnchor(t, a.anchor) ?? []) : []))) });
  });
  const which = anchors.map((a) => `${a.id} ${a.open}`).join();
  useEffect(() => mark.current(), [which]);

  useEffect(() => {
    const sync = new DocSync(WORDS[kind].app, id, first.current, (s, message) => setState({ s, message }), canEdit ? user.id : null);
    const text = (body.current = sync.doc.getText("body"));
    let soon: ReturnType<typeof setTimeout> | undefined;
    const color = colourOf(user.id);
    if (canEdit) sync.awareness.setLocalStateField("user", { name: user.name, color, colorLight: `${color}33`, id: user.id });
    else sync.awareness.setLocalState(null);
    const undo = new Y.UndoManager(text);
    view.current = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text.toString(),
        extensions: [
          Prec.high(keymap.of([{ key: "Enter", run: (v) => enter.current(v) }])),
          keymap.of([...yUndoManagerKeymap, ...markdownKeymap, ...defaultKeymap, indentWithTab]),
          markdown(),
          look,
          chips,
          pullStates,
          databases(setPlaces),
          blocks,
          marks,
          pasting,
          autocompletion({ override: [mentions, commands], icons: false }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": WORDS[kind].label, spellcheck: "true" }),
          EditorState.readOnly.of(!canEdit),
          EditorView.editable.of(canEdit),
          placeholder(WORDS[kind].write),
          yCollab(text, sync.awareness, { undoManager: undo }),
        ],
      }),
    });
    const onText = () => {
      setText(text.toString());
      if (discussed.current.length) soon ??= setTimeout(() => ((soon = undefined), mark.current()), 200);
    };
    onText();
    mark.current();
    text.observe(onText);
    const onPeople = () => {
      const all = [...sync.awareness.getStates()].filter(([client]) => client !== sync.doc.clientID).flatMap(([, s]) => (s.user ? [s.user as { id: string; name: string; color: string }] : []));
      setOthers([...new Map(all.filter((u) => u.id !== user.id).map((u) => [u.id, u])).values()]);
    };
    sync.awareness.on("change", onPeople);
    const onLeave = (e: BeforeUnloadEvent) => {
      if (sync.atRisk) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    const onPick = () => setPicking(true);
    view.current.dom.addEventListener("pick-database", onPick);
    sync.start();
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      clearTimeout(soon);
      sync.stop();
      view.current?.destroy();
      view.current = body.current = null;
      undo.destroy();
      sync.doc.destroy();
    };
  }, [kind, id, user.id, user.name, canEdit]);

  /** Makes the line the cursor is on a task, and puts a link to it in the line's place. */
  async function makeTask(v: EditorView, then = "") {
    const { text: line, number } = v.state.doc.lineAt(v.state.selection.main.head);
    const m = /^(\s*)(?:[-*]\s+)?(?:\[([ xX])\]\s+)?(?:\/task\s*)?(.*)$/.exec(line)!;
    const title = m[3]!.trim();
    if (!title || title.includes("](task:")) return setError(title ? "That line is already a task." : "Put the cursor on a line with some text first.");
    if (making.current.has(line)) return;
    if (isPrivate && !window.confirm(words.alone)) return;
    making.current.add(line);
    const result = await taskFromLine({ kind, id }, title.replace(/@\[([^\]]+)\]\([^)]*\)/g, "$1"), /x/i.test(m[2] ?? "")).catch(() => ({ error: "Couldn't reach the server. Try again once you're back online." }) as { error?: string; token?: string });
    making.current.delete(line);
    setError(result.error);
    if (!result.token) return;
    // Someone may have changed the note meanwhile: find the line again, or put the link at the end.
    const doc = v.state.doc;
    const all = [number, ...Array.from({ length: doc.lines }, (_, i) => i + 1)];
    const at = all.find((n) => n <= doc.lines && doc.line(n).text === line);
    const now = at === undefined ? null : doc.line(at);
    const insert = `${m[1]}- [${m[2] ?? " "}] ${result.token}${then}`;
    v.dispatch(now ? { changes: { from: now.from, to: now.to, insert }, selection: { anchor: now.from + insert.length } } : { changes: { from: doc.length, insert: `\n${insert}` } });
    v.focus();
  }
  const making = useRef(new Set<string>());
  enter.current = (v) => {
    const { main } = v.state.selection;
    const line = v.state.doc.lineAt(main.head);
    const slash = SLASH.exec(line.text);
    if (!slash || !main.empty || line.text.length === slash[0].length) return false;
    void makeTask(v, "\n");
    return true;
  };

  function scrollToLine(line: number) {
    const v = view.current;
    if (!v) return;
    const n = Math.max(1, Math.min(v.state.doc.lines, line));
    const target = v.state.doc.line(n);
    v.dispatch({ selection: { anchor: target.from }, effects: EditorView.scrollIntoView(target.from, { y: "start" }) });
    v.focus();
  }
  function jumpToLine(line: number, heading: number) {
    if (!reading) return scrollToLine(line);
    if (!canEdit) {
      const headings = readBody.current?.querySelectorAll<HTMLElement>(":scope > .rich > :is(h1,h2,h3,h4,h5,h6)");
      headings?.[heading]?.scrollIntoView({ block: "start" });
      return;
    }
    setReading(false);
    requestAnimationFrame(() => requestAnimationFrame(() => scrollToLine(line)));
  }

  async function attachFile(f: File) {
    const file = await sendFile(uploadUrl(f.name, kind === "note" ? { note: id } : { home: isPrivate ? "private" : "shared" }), f);
    const v = view.current!;
    const at = v.state.selection.main.head;
    const insert = `${mentionToken({ label: file.name, kind: "file", id: file.id })} `;
    v.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
    v.focus();
    return file.overLimit ? "Attached. The workspace is now over its storage allowance." : undefined;
  }

  /** Shows the part of the note a discussion is about. */
  const showAnchor = useRef<(id: string) => void>(() => {});
  showAnchor.current = (which) => {
    const a = anchors.find((x) => x.id === which);
    const span = a && body.current && findAnchor(body.current, a.anchor);
    if (!span) return setError("That part of the note has been deleted.");
    setError(undefined);
    if (reading && !canEdit) return void findOnPage(readBody.current!, shorten(body.current!.toString().slice(span.from, span.to), 200));
    const go = () => {
      const v = view.current!;
      v.dispatch({ selection: { anchor: span.from, head: span.to }, effects: EditorView.scrollIntoView(span.from, { y: "center" }) });
      v.focus();
    };
    if (!reading) return go();
    setReading(false);
    requestAnimationFrame(() => requestAnimationFrame(go));
  };
  useEffect(() => {
    const onShow = (e: Event) => showAnchor.current((e as CustomEvent<string>).detail);
    window.addEventListener(SHOW_ANCHOR, onShow);
    return () => window.removeEventListener(SHOW_ANCHOR, onShow);
  }, []);

  useEffect(() => {
    if (reading) return;
    return giveSelection(() => {
      const v = view.current;
      return v ? v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to) : "";
    });
  }, [reading]);

  /** Takes what's selected to the comment box, to say something about it. */
  function quote() {
    const v = view.current!;
    const { from, to } = v.state.selection.main;
    const chosen = reading ? selectedText() : v.state.sliceDoc(from, to).replace(/^(?:#{1,4}|>)\s+/gm, "");
    if (!chosen.trim()) return setError("Select what you want to comment on first.");
    setError(undefined);
    const form = document.querySelector(".talk__form");
    const t = body.current!;
    let anchor: NoteAnchor | null = null;
    // Only notes keep which part a comment is about. Elsewhere it quotes the words.
    if (kind !== "note") anchor = null;
    else if (!reading) anchor = makeAnchor(t, from, to);
    else {
      // What's on the page is without its Markdown. If the same words are in the text just once, those are meant.
      const words = chosen.trim();
      const all = t.toString();
      const at = words.length > ANCHOR_TEXT ? -1 : all.indexOf(words);
      if (at >= 0 && all.indexOf(words, at + 1) < 0) anchor = makeAnchor(t, at, at + words.length);
    }
    form?.dispatchEvent(anchor ? new CustomEvent("anchor", { detail: anchor }) : new CustomEvent("quote", { detail: shorten(chosen, 1000) }));
  }

  return (
    <div className={kind === "row" ? "editor editor--row" : "editor"}>
      <div className="editor__bar">
        <div className="tabs" role="group" aria-label="View">
          {canEdit && (
            <button type="button" aria-pressed={!reading} onClick={() => setReading(false)}>
              Write
            </button>
          )}
          <button type="button" aria-pressed={reading} onClick={() => setReading(true)}>
            Read
          </button>
        </div>
        {canEdit && !reading && (
          <button type="button" className="quiet" onClick={() => void makeTask(view.current!)}>
            Make this line a task
          </button>
        )}
        {canEdit && !reading && (
          <PickFiles onFile={attachFile} multiple className="quiet">
            Attach files
          </PickFiles>
        )}
        {canEdit && !reading && (
          <button type="button" className="quiet" aria-expanded={picking} onClick={() => setPicking(!picking)}>
            Show a database
          </button>
        )}
        {/* Pressing it mustn't let go of the selection. */}
        <button type="button" className="quiet" onMouseDown={(e) => e.preventDefault()} onClick={quote}>
          Comment on selection
        </button>
        <span className="editor__who">
          {others.map((o) => (
            <span key={o.name} style={{ borderColor: o.color }}>
              {o.name}
            </span>
          ))}
        </span>
        <span className={state.s === "saved" || state.s === "saving" ? "note" : "is-late"} role="status">
          {canEdit || state.s === "refused" ? `${STATE[state.s]}${state.message ? `: ${state.message}` : ""}` : words.read}
        </span>
      </div>
      {canEdit && !reading && (
        <div className="editor__tools" role="toolbar" aria-label="Formatting">
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => applyBlock(view.current!, "h1")} aria-label="Heading 1" title="Heading 1">
            H1
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => applyBlock(view.current!, "h2")} aria-label="Heading 2" title="Heading 2">
            H2
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => wrapInline(view.current!, "**")} aria-label="Bold" title="Bold">
            <strong>B</strong>
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => wrapInline(view.current!, "*")} aria-label="Italic" title="Italic">
            <em>I</em>
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => wrapInline(view.current!, "`")} aria-label="Code" title="Code">
            <code>{"</>"}</code>
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => applyBlock(view.current!, "quote")} aria-label="Quote" title="Quote">
            Quote
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => applyBlock(view.current!, "checklist")} aria-label="Checklist" title="Checklist">
            Checklist
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => applyBlock(view.current!, "callout")} aria-label="Callout" title="Callout">
            Callout
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => wrapLink(view.current!)} aria-label="Link" title="Link">
            Link
          </button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {picking && !reading && (
        <PickDatabase
          onDone={(embed) => {
            setPicking(false);
            if (embed) insertEmbed(view.current!, embed);
            else view.current!.focus();
          }}
        />
      )}
      <div className={outline.length ? "editor__body editor__body--outlined" : "editor__body"}>
        <div ref={readBody}>
          <div ref={host} hidden={reading} className="editor__write" />
          {!reading && places.map((p) => createPortal(<DatabaseEmbed {...p.embed} />, p.el, p.key))}
          {reading && (text.trim() ? <Rich text={text} base={1} refs={refs} embed={(e) => <DatabaseEmbed {...e} />} /> : <p className="note">{words.empty}</p>)}
        </div>
        {outline.length > 0 && (
          <nav className="editor__outline" aria-label="Outline">
            <h2>Outline</h2>
            <ol>
              {outline.map((h, i) => (
                <li key={`${h.line}-${i}`} data-level={h.level}>
                  <button type="button" className="quiet" onClick={() => jumpToLine(h.line, i)}>
                    {h.text}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        )}
      </div>
    </div>
  );
}
