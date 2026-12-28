"use client";

import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownKeymap } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, Prec, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, keymap, MatchDecorator, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { kindLabel, TASK_STATUS_LABEL, type EntityRef } from "@platform/team/model";
import { embedToken, findMentions, mentionToken, readEmbed, shorten, type Embed } from "@platform/team/text";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { DatabaseEmbed } from "@/components/database-embed";
import { searchAll } from "@/components/mention-input";
import { currentRefs, useRefs } from "@/components/refs";
import { PickFiles } from "@/components/upload";
import { findPulls, pullClass, readPull } from "@platform/team/pulls";
import { colourOf } from "@/lib/colours";
import { DocSync, STATE, type SyncState } from "@/lib/doc-sync";
import { embedFrom } from "@/lib/embed";
import { sendFile, uploadUrl } from "@/lib/send-file";
import { Rich } from "@/components/rich";
import { moveTask } from "../../tasks/actions";
import { taskFromLine } from "../actions";
import { chooseDatabases, PickDatabase } from "./pick-database";

class Chip extends WidgetType {
  constructor(
    readonly label: string,
    readonly kind: string,
    readonly id: string,
    /** For a checklist line that is a task: the task as it is now, once that's known. */
    readonly task?: EntityRef | undefined,
    readonly canEdit = false,
  ) {
    super();
  }
  override eq(o: Chip) {
    return o.label === this.label && o.id === this.id && o.kind === this.kind && o.task?.status === this.task?.status;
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
    a.textContent = (this.kind === "user" ? "@" : "") + this.label;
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
  decoration: (m, view) => Decoration.replace({ widget: new Chip(m[1]!, m[2]!, m[3]!, m[0].startsWith("@") ? undefined : (currentRefs().get(`task:${m[3]!}`) ?? undefined), !view.state.readOnly) }),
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

/** Somewhere React can draw a database, inside the editor. */
interface Place {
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
      onPlaces((was) => [...was, { el, embed: this.embed }]);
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
function commands(c: CompletionContext): CompletionResult | null {
  const m = c.matchBefore(/^\s*(?:[-*]\s+(?:\[[ xX]\]\s+)?)?\/[a-z]*$/);
  if (!m) return null;
  const database = { label: "/database", detail: "show its rows here", apply: (v: EditorView, _: unknown, from: number, to: number) => (v.dispatch({ changes: { from, to } }), v.dom.dispatchEvent(new Event("pick-database"))) };
  return { from: m.to - (m.text.length - m.text.indexOf("/")), options: [{ label: "/task", detail: "write the task, then press Enter", apply: "/task " }, database] };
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
export function NoteEditor({ app = "notes", id, start, user, canEdit, isPrivate }: { /** A note, or the page of a database row. */ app?: "notes" | "rows"; id: string; isPrivate: boolean; start: { seq: number; update: string | null }; user: { id: string; name: string }; canEdit: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  // Only what was loaded first matters: from then on the document keeps itself up to date.
  const first = useRef(start);
  const [state, setState] = useState<{ s: SyncState; message?: string | undefined }>({ s: "saved" });
  const [others, setOthers] = useState<{ name: string; color: string }[]>([]);
  const [reading, setReading] = useState(!canEdit);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [places, setPlaces] = useState<Place[]>([]);
  const [picking, setPicking] = useState(false);
  const keys = useMemo(() => [...findMentions(text).flatMap((m) => (m.kind === "task" ? [`task:${m.id}`] : [])), ...findPulls(text).map((id) => `pull:${id}`)], [text]);
  const refs = useRefs(keys);
  useEffect(() => view.current?.dispatch({ effects: looked.of(null) }), [refs]);
  // The editor is made once, and calls whatever this is by then.
  const enter = useRef<(v: EditorView) => boolean>(() => false);

  useEffect(() => {
    const sync = new DocSync(app, id, first.current, (s, message) => setState({ s, message }), canEdit ? user.id : null);
    const body = sync.doc.getText("body");
    const color = colourOf(user.id);
    if (canEdit) sync.awareness.setLocalStateField("user", { name: user.name, color, colorLight: `${color}33`, id: user.id });
    else sync.awareness.setLocalState(null);
    const undo = new Y.UndoManager(body);
    view.current = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: body.toString(),
        extensions: [
          Prec.high(keymap.of([{ key: "Enter", run: (v) => enter.current(v) }])),
          keymap.of([...yUndoManagerKeymap, ...markdownKeymap, ...defaultKeymap, indentWithTab]),
          markdown(),
          look,
          chips,
          pullStates,
          databases(setPlaces),
          pasting,
          autocompletion({ override: [mentions, commands], icons: false }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": app === "rows" ? "Page" : "Note", spellcheck: "true" }),
          EditorState.readOnly.of(!canEdit),
          EditorView.editable.of(canEdit),
          placeholder("Write. Markdown works, @ links people, tasks, mail and more, /task makes a task and /database shows one."),
          yCollab(body, sync.awareness, { undoManager: undo }),
        ],
      }),
    });
    const onText = () => setText(body.toString());
    onText();
    body.observe(onText);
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
      sync.stop();
      view.current?.destroy();
      undo.destroy();
      sync.doc.destroy();
    };
  }, [app, id, user.id, user.name, canEdit]);

  /** Makes the line the cursor is on a task, and puts a link to it in the line's place. */
  async function makeTask(v: EditorView, then = "") {
    const { text: line, number } = v.state.doc.lineAt(v.state.selection.main.head);
    const m = /^(\s*)(?:[-*]\s+)?(?:\[([ xX])\]\s+)?(?:\/task\s*)?(.*)$/.exec(line)!;
    const title = m[3]!.trim();
    if (!title || title.includes("](task:")) return setError(title ? "That line is already a task." : "Put the cursor on a line with some text first.");
    if (making.current.has(line)) return;
    if (isPrivate && !window.confirm("Everyone in the workspace can see tasks, but only you can see this note. Make this line a task anyway?")) return;
    making.current.add(line);
    const result = await taskFromLine({ kind: app === "rows" ? "row" : "note", id }, title.replace(/@\[([^\]]+)\]\([^)]*\)/g, "$1"), /x/i.test(m[2] ?? "")).catch(() => ({ error: "Couldn't reach the server. Try again once you're back online." }) as { error?: string; token?: string });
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

  async function attachFile(f: File) {
    const file = await sendFile(uploadUrl(f.name, app === "rows" ? { home: "shared" } : { note: id }), f);
    const v = view.current!;
    const at = v.state.selection.main.head;
    const insert = `${mentionToken({ label: file.name, kind: "file", id: file.id })} `;
    v.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
    v.focus();
    return file.overLimit ? "Attached. The workspace is now over its storage allowance." : undefined;
  }

  /** Puts what's selected in the comment box, to say something about it. */
  function quote() {
    const v = view.current!;
    const { from, to } = v.state.selection.main;
    const chosen = reading ? String(window.getSelection() ?? "") : v.state.sliceDoc(from, to).replace(/^(?:#{1,4}|>)\s+/gm, "");
    if (!chosen.trim()) return setError("Select what you want to comment on first.");
    setError(undefined);
    document.querySelector(".talk__form")?.dispatchEvent(new CustomEvent("quote", { detail: shorten(chosen, 1000) }));
  }

  return (
    <div className="editor">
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
          {canEdit || state.s === "refused" ? `${STATE[state.s]}${state.message ? `: ${state.message}` : ""}` : app === "rows" ? "You can read this" : "You can read this note"}
        </span>
      </div>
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
      <div ref={host} hidden={reading} className="editor__write" />
      {!reading && places.map((p, i) => createPortal(<DatabaseEmbed {...p.embed} />, p.el, String(i)))}
      {reading && (text.trim() ? <Rich text={text} base={1} refs={refs} embed={(e) => <DatabaseEmbed {...e} />} /> : <p className="note">{app === "rows" ? "Nothing is written here." : "This note is empty."}</p>)}
    </div>
  );
}
