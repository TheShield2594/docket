"use client";

import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownKeymap } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState, Prec, StateEffect } from "@codemirror/state";
import { Decoration, EditorView, keymap, MatchDecorator, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { kindLabel, TASK_STATUS_LABEL, type EntityRef } from "@platform/team/model";
import { findMentions, mentionToken } from "@platform/team/text";
import { useEffect, useMemo, useRef, useState } from "react";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { searchAll } from "@/components/mention-input";
import { currentRefs, useRefs } from "@/components/refs";
import { PickFiles } from "@/components/upload";
import { sendFile, uploadUrl } from "@/lib/send-file";
import { Rich } from "@/components/rich";
import { moveTask } from "../../tasks/actions";
import { taskFromLine } from "../actions";
import { NoteSync, type SyncState } from "./sync";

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
  // With the box before it, if it's a checklist line that is a task: the task's own status takes the box's place.
  regexp: /(?:[-*] \[[ xX]\] (?=@\[[^\]\n]{1,200}\]\(task:))?@\[([^\]\n]{1,200})\]\(([a-z]{2,16}):([A-Za-z0-9_]{1,64})\)/g,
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
  return m ? { from: m.to - (m.text.length - m.text.indexOf("/")), options: [{ label: "/task", detail: "write the task, then press Enter", apply: "/task " }] } : null;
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
/** Cursor colours. Each is over 4.5:1 with the dark name label on it. Amber is kept for "new". */
const COLOURS = ["#7fb3e8", "#8fd0a5", "#d9a3d6", "#e59a8c", "#b9b4f0", "#8ccfd1"];
const colourOf = (id: string) => COLOURS[[...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % COLOURS.length]!;

const STATE: Record<SyncState, string> = { saved: "Saved", saving: "Saving…", offline: "Offline. Your changes are kept here and will be sent.", refused: "Not saved" };

export function NoteEditor({ id, start, user, canEdit, isPrivate }: { id: string; isPrivate: boolean; start: { seq: number; update: string | null }; user: { id: string; name: string }; canEdit: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  // Only what was loaded first matters: from then on the document keeps itself up to date.
  const first = useRef(start);
  const [state, setState] = useState<{ s: SyncState; message?: string | undefined }>({ s: "saved" });
  const [others, setOthers] = useState<{ name: string; color: string }[]>([]);
  const [reading, setReading] = useState(!canEdit);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const taskKeys = useMemo(() => findMentions(text).flatMap((m) => (m.kind === "task" ? [`task:${m.id}`] : [])), [text]);
  const refs = useRefs(taskKeys);
  useEffect(() => view.current?.dispatch({ effects: looked.of(null) }), [refs]);
  // The editor is made once, and calls whatever this is by then.
  const enter = useRef<(v: EditorView) => boolean>(() => false);

  useEffect(() => {
    const sync = new NoteSync(id, first.current, (s, message) => setState({ s, message }));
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
          autocompletion({ override: [mentions, commands], icons: false }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": "Note", spellcheck: "true" }),
          EditorState.readOnly.of(!canEdit),
          EditorView.editable.of(canEdit),
          placeholder("Write. Markdown works, @ links people, tasks, mail and more, and /task makes a task."),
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
      if (sync.unsent) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    sync.start();
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      sync.stop();
      view.current?.destroy();
      undo.destroy();
      sync.doc.destroy();
    };
  }, [id, user.id, user.name, canEdit]);

  /** Makes the line the cursor is on a task, and puts a link to it in the line's place. */
  async function makeTask(v: EditorView, then = "") {
    const { text: line, number } = v.state.doc.lineAt(v.state.selection.main.head);
    const m = /^(\s*)(?:[-*]\s+)?(?:\[([ xX])\]\s+)?(?:\/task\s*)?(.*)$/.exec(line)!;
    const title = m[3]!.trim();
    if (!title || title.includes("](task:")) return setError(title ? "That line is already a task." : "Put the cursor on a line with some text first.");
    if (making.current.has(line)) return;
    if (isPrivate && !window.confirm("Everyone in the workspace can see tasks, but only you can see this note. Make this line a task anyway?")) return;
    making.current.add(line);
    const result = await taskFromLine(id, title.replace(/@\[([^\]]+)\]\([^)]*\)/g, "$1"), /x/i.test(m[2] ?? "")).catch(() => ({ error: "Couldn't reach the server. Try again once you're back online." }) as { error?: string; token?: string });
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
    const file = await sendFile(uploadUrl(f.name, { note: id }), f);
    const v = view.current!;
    const at = v.state.selection.main.head;
    const insert = `${mentionToken({ label: file.name, kind: "file", id: file.id })} `;
    v.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
    v.focus();
    return file.overLimit ? "Attached. The workspace is now over its storage allowance." : undefined;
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
        <span className="editor__who">
          {others.map((o) => (
            <span key={o.name} style={{ borderColor: o.color }}>
              {o.name}
            </span>
          ))}
        </span>
        <span className={state.s === "saved" || state.s === "saving" ? "note" : "is-late"} role="status">
          {canEdit || state.s === "refused" ? `${STATE[state.s]}${state.message ? `: ${state.message}` : ""}` : "You can read this note"}
        </span>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div ref={host} hidden={reading} className="editor__write" />
      {reading && (text.trim() ? <Rich text={text} base={1} refs={refs} /> : <p className="note">This note is empty.</p>)}
    </div>
  );
}
