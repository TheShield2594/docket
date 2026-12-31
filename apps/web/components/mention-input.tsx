"use client";

import { kindLabel, type EntityRef } from "@platform/team/model";
import { findMentions, mentionToken } from "@platform/team/text";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { keepDraft, loadDraft } from "../lib/drafts";
import { sendFile, uploadUrl } from "../lib/send-file";
import { AddEmoji, EmojiPicker } from "./emoji-picker";
import { PickFiles } from "./upload";

/** What people type is `@Label`; what's saved is a token with the ID. This keeps the two in step. */
export function toVisible(raw: string, /** Labels already in use. New ones are added. */ tokens = new Map<string, string>()): { text: string; tokens: Map<string, string> } {
  let text = raw;
  for (const m of findMentions(raw)) {
    const token = mentionToken(m);
    const label = uniqueLabel(tokens, m.label, token);
    tokens.set(label, token);
    text = text.replaceAll(token, `@${label}`);
  }
  return { text, tokens };
}
export function uniqueLabel(tokens: Map<string, string>, label: string, token: string): string {
  let name = label;
  for (let i = 2; tokens.has(name) && tokens.get(name) !== token; i++) name = `${label} (${i})`;
  return name;
}
export function toRaw(text: string, tokens: Map<string, string>): string {
  if (!tokens.size) return text;
  // Longest first, so "@Ann Lee" isn't taken for "@Ann".
  const labels = [...tokens.keys()].sort((a, b) => b.length - a.length).map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.replace(new RegExp(`@(${labels.join("|")})(?![\\p{L}\\p{N}])`, "gu"), (_, label: string) => tokens.get(label)!);
}

export async function searchAll(q: string, signal?: AbortSignal): Promise<EntityRef[]> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal });
  return res.ok ? ((await res.json()) as EntityRef[]) : [];
}

interface Props {
  name: string;
  label: string;
  /** Shows the label above the box instead of only to screen readers. */
  showLabel?: boolean;
  defaultValue?: string;
  placeholder?: string;
  rows?: number;
  required?: boolean;
  autoFocus?: boolean;
  /** Enter sends, Shift+Enter starts a new line. */
  enterSends?: boolean;
  /** Offers to attach files, kept in Files where the same people can see them: "shared", "private" or a channel's ID.
   * "staged" keeps them private and sends their IDs as `uploaded`, for whoever saves the form to share. */
  attach?: Attach | undefined;
  /** Offers to put in an emoji. */
  emoji?: boolean;
  /** Keeps what's written in this browser under this name until it's sent. */
  draft?: string;
}
/** Where attached files go. In a note, whoever can see the note can see them, also once that changes. */
export type Attach = string | { note: string } | { row: string } | { task: string };

/** Browsers call every pasted picture "image.png". The time tells them apart. */
function named(f: File): File {
  if (!/^image\.\w+$/.test(f.name)) return f;
  const now = new Date();
  const at = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace("T", " ").replaceAll(":", ".");
  return new File([f], `Pasted image ${at}${f.name.slice(5)}`, { type: f.type });
}

export function MentionInput({ name, label, showLabel, defaultValue = "", placeholder, rows = 3, required, autoFocus, enterSends, attach, emoji, draft }: Props) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const initial = useMemo(() => toVisible(defaultValue), [defaultValue]);
  const [text, setText] = useState(initial.text);
  const tokens = useRef(initial.tokens);
  const [menu, setMenu] = useState<{ start: number; q: string } | null>(null);
  const [found, setFound] = useState<EntityRef[]>([]);
  const [active, setActive] = useState(0);
  const [staged, setStaged] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [early, setEarly] = useState(false);
  const take = useRef<((files: File[]) => void) | null>(null);
  const kept = useRef(initial.text);

  // Before what's below, which would take the empty box for the draft.
  useEffect(() => {
    const was = draft && !box.current?.value ? loadDraft(draft) : "";
    if (!was) return;
    const shown = toVisible(was, tokens.current).text;
    kept.current = shown;
    setText(shown);
  }, [draft]);
  useEffect(() => {
    if (!draft || text === kept.current) return;
    kept.current = text;
    keepDraft(draft, toRaw(text, tokens.current));
  }, [draft, text]);

  // Files can be dropped anywhere in the part of the page this box writes to, not only on the box.
  const attaches = !!attach;
  useEffect(() => {
    const form = box.current?.form;
    const zone = form?.closest<HTMLElement>("[data-drop]") ?? form;
    if (!attaches || !zone) return;
    const has = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const over = (e: DragEvent) => {
      if (!has(e)) return;
      e.preventDefault();
      zone.dataset.over = "";
    };
    const leave = (e: DragEvent) => {
      if (!zone.contains(e.relatedTarget as Node | null)) delete zone.dataset.over;
    };
    const drop = (e: DragEvent) => {
      delete zone.dataset.over;
      if (!has(e)) return;
      e.preventDefault();
      take.current?.([...e.dataTransfer!.files]);
    };
    zone.addEventListener("dragover", over);
    zone.addEventListener("dragleave", leave);
    zone.addEventListener("drop", drop);
    return () => {
      delete zone.dataset.over;
      zone.removeEventListener("dragover", over);
      zone.removeEventListener("dragleave", leave);
      zone.removeEventListener("drop", drop);
    };
  }, [attaches]);

  // Sending now would leave the file out. Caught on the form itself, before React hears of it.
  useEffect(() => {
    const form = box.current?.form;
    if (!uploading || !form) return setEarly(false);
    const wait = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      setEarly(true);
    };
    form.addEventListener("submit", wait);
    return () => form.removeEventListener("submit", wait);
  }, [uploading]);

  useEffect(() => {
    const form = box.current?.form;
    const onReset = () => {
      setText(initial.text);
      tokens.current = new Map(initial.tokens);
      setMenu(null);
    };
    const onRestore = (e: Event) => {
      const sent = toVisible(String((e as CustomEvent<FormData>).detail.get(name) ?? ""));
      if (box.current?.value) return;
      tokens.current = sent.tokens;
      setText(sent.text);
    };
    // Something chosen elsewhere on the page, to say something about.
    const onQuote = (e: Event) => {
      const quote = toVisible((e as CustomEvent<string>).detail.trim(), tokens.current).text.split("\n").map((l) => `> ${l}`).join("\n");
      setText((now) => `${now.trim() ? `${now.trimEnd()}\n\n` : ""}${quote}\n\n`);
      box.current?.focus();
    };
    form?.addEventListener("quote", onQuote);
    form?.addEventListener("reset", onReset);
    form?.addEventListener("restore", onRestore);
    return () => {
      form?.removeEventListener("quote", onQuote);
      form?.removeEventListener("reset", onReset);
      form?.removeEventListener("restore", onRestore);
    };
  }, [initial, name]);

  useEffect(() => {
    if (!menu) return setFound([]);
    const stop = new AbortController();
    const t = setTimeout(() => {
      searchAll(menu.q, stop.signal)
        .then((r) => {
          setFound(r.slice(0, 8));
          setActive(0);
        })
        .catch(() => {});
    }, 120);
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [menu]);

  function look(el: HTMLTextAreaElement) {
    const before = el.value.slice(0, el.selectionStart);
    const m = /(?:^|[\s(])@([^\s@][^@\n]{0,40}|)$/.exec(before);
    setMenu(m ? { start: before.length - m[1]!.length - 1, q: m[1]! } : null);
  }

  /** What to type for a thing, remembering its ID. */
  function visible(e: Pick<EntityRef, "kind" | "id" | "title">): string {
    const token = mentionToken({ label: e.title, kind: e.kind, id: e.id });
    const shown = uniqueLabel(tokens.current, findMentions(token)[0]!.label, token);
    tokens.current.set(shown, token);
    return shown;
  }

  async function attachFile(f: File) {
    const file = await sendFile(uploadUrl(f.name, typeof attach === "object" ? attach : { home: attach === "staged" ? "private" : attach! }), f);
    if (attach === "staged") setStaged((all) => [...all, file.id]);
    const shown = visible({ kind: "file", id: file.id, title: file.name });
    setText((now) => `${now}${now && !/\s$/.test(now) ? " " : ""}@${shown} `);
    box.current?.focus();
    return file.overLimit ? "Attached. The workspace is now over its storage allowance." : undefined;
  }

  /** Puts something in where the cursor is, or in place of what's selected. */
  function insert(what: string) {
    const el = box.current!;
    const at = el.selectionStart + what.length;
    flushSync(() => setText(text.slice(0, el.selectionStart) + what + text.slice(el.selectionEnd)));
    el.focus();
    el.setSelectionRange(at, at);
  }

  function choose(e: EntityRef) {
    const el = box.current!;
    const shown = visible(e);
    const head = `${text.slice(0, menu!.start)}@${shown} `;
    // Now, not on the next frame: whoever is typing doesn't stop for the menu.
    flushSync(() => {
      setText(head + text.slice(el.selectionStart).replace(/^ /, ""));
      setMenu(null);
    });
    el.focus();
    el.setSelectionRange(head.length, head.length);
  }

  const open = menu !== null && found.length > 0;
  return (
    <div className="mention">
      {staged.map((x) => (
        <input key={x} type="hidden" name="uploaded" value={x} />
      ))}
      <label htmlFor={id} className={showLabel ? undefined : "sr-only"}>
        {label}
      </label>
      <textarea
        id={id}
        ref={box}
        value={text}
        rows={rows}
        required={required}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-autocomplete="list"
        aria-controls={open ? `${id}-list` : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        onChange={(e) => {
          setText(e.target.value);
          look(e.target);
        }}
        onPaste={(e) => {
          // Spreadsheets and documents put a picture beside the words. The words are what's meant.
          if (!attach || !e.clipboardData.files.length || e.clipboardData.types.includes("text/plain")) return;
          e.preventDefault();
          take.current?.([...e.clipboardData.files].map(named));
        }}
        onBlur={() => setTimeout(() => setMenu(null), 150)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (open) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              return setActive((active + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              return choose(found[active]!);
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              return setMenu(null);
            }
          }
          if (e.key === "Enter" && ((enterSends && !e.shiftKey) || e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (text.trim()) e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {(attach || emoji) && (
        <div className="mention__attach">
          {emoji && (
            <EmojiPicker label="Add an emoji" className="quiet" onPick={insert}>
              <AddEmoji />
            </EmojiPicker>
          )}
          {attach && (
            <>
              <PickFiles onFile={attachFile} onBusy={setUploading} take={take} multiple className="quiet">
                Attach files
              </PickFiles>
              <span className="note" role="status">
                {early && "Send it once the file is attached."}
              </span>
            </>
          )}
        </div>
      )}
      <input type="hidden" name={name} value={toRaw(text, tokens.current)} />
      {open && (
        <ul className="menu" role="listbox" id={`${id}-list`} aria-label="Mention">
          {found.map((e, i) => (
            <li key={`${e.kind}:${e.id}`} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseDown={(ev) => (ev.preventDefault(), choose(e))}>
              <span className="kind">{kindLabel(e.kind)}</span>
              <span className="menu__title">{e.title}</span>
              <span className="menu__detail">{e.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
