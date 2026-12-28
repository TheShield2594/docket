"use client";

import { FOLLOW_UP_PRESETS } from "@platform/team/mail-followup";
import { SEND_LATER, UNDO_SEND_MS, undoDeadline, undoWindow } from "@platform/team/mail-schedule";
import { applyFormat, appendSignature, formatSignature, hasSignature, insertSnippet, markdownToHtml, removeSignature, snippetSubject, toggleSignature, type ComposeFormat, type SelectionEdit } from "@platform/team/mail-compose";
import type { DraftKey, MailSnippet } from "@platform/team/server";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ActionForm } from "@/components/forms";
import { compose } from "./actions";
import { Attach, takeBack, type Attached } from "./attach";

/** Something started earlier, as it was when the page was made. */
export interface Started {
  id: string;
  rev: string;
  mailboxId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  attachments: Attached[];
}

/** How long after the last change it's saved. */
const PAUSE_MS = 1000;
/** Browsers refuse to finish bigger requests after the page has gone. */
const KEEPALIVE_MAX = 60_000;
/** Also where there's no `crypto.randomUUID`, which needs a secure address. */
const token = (prefix: string) => prefix + [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

const FORMATS: { id: ComposeFormat; label: string; mark: string }[] = [
  { id: "bold", label: "Bold", mark: "B" },
  { id: "italic", label: "Italic", mark: "I" },
  { id: "link", label: "Link", mark: "Link" },
  { id: "bullet", label: "Bulleted list", mark: "• List" },
  { id: "quote", label: "Quote", mark: "Quote" },
];

/** Writes a new mail or an answer. What's written is kept as a draft until it's sent or thrown away. */
export function Write({
  boxes,
  mailboxId,
  threadId,
  contacts,
  signature,
  snippets,
  to = "",
  cc = "",
  draft,
  onDone,
}: {
  boxes?: { id: string; label: string; signature?: string | null }[];
  mailboxId: string;
  threadId?: string;
  contacts?: { id: string; name: string; email: string }[];
  /** For a reply, whose mailbox is fixed. */
  signature?: string | null;
  snippets?: Pick<MailSnippet, "id" | "title" | "shortcut" | "subject" | "body" | "shared">[];
  to?: string;
  cc?: string;
  draft?: Started | undefined;
  onDone?: (draftId: string, revs: string[]) => void;
}) {
  const router = useRouter();
  // As it was when this opened: the page refreshes while someone's writing, and what they've typed is newer.
  // Its draft too: one that turns up later is another window's, and not to be written over.
  const [opened] = useState(draft);
  const [start] = useState(() => ({ mailboxId, to, cc, bcc: "", subject: "", text: "", attachments: [] as Attached[], ...draft }));
  const signatureFor = (id: string) => formatSignature(boxes ? (boxes.find((b) => b.id === id)?.signature ?? null) : (signature ?? null));
  const initialSignature = formatSignature(boxes ? (boxes.find((b) => b.id === start.mailboxId)?.signature ?? null) : (signature ?? null));
  const [mailbox, setMailbox] = useState(start.mailboxId);
  const [text, setText] = useState(() => (start.text ? start.text : initialSignature ? appendSignature("", initialSignature) : ""));
  const [subject, setSubject] = useState(start.subject);
  const [includeSignature, setIncludeSignature] = useState(() => !start.text || (initialSignature ? hasSignature(start.text, initialSignature) : true));
  const [preview, setPreview] = useState(false);
  const [snippetId, setSnippetId] = useState("");
  const [sendChoice, setSendChoice] = useState("");
  const [remindChoice, setRemindChoice] = useState("");
  const [status, setStatus] = useState<{ text: string; problem?: boolean }>({ text: "" });
  const [undo, setUndo] = useState<{ deadline: number } | null>(null);
  const [tick, setTick] = useState(() => Date.now());
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const key = useRef<DraftKey>(null);
  const now = useRef({ changed: false, saved: false, exists: !!opened, held: false, stopped: false, timer: 0, last: Promise.resolve() });
  const undoPending = useRef<{ finish: (choice: "send" | "undo") => void } | null>(null);
  const skipDone = useRef(false);

  const activeSignature = signatureFor(mailbox);

  /** Every version this form has opened or saved. */
  const revs = useRef(opened ? [opened.rev] : []);

  /** The next version, and the one it follows. Each save has its own, so another window can tell that there's been one. */
  function keyOf(): DraftKey {
    return (key.current ??= { id: opened?.id ?? token("mdr_"), rev: token("r"), ...(opened ? { seen: opened.rev } : {}) });
  }

  /** Saves what's in the form, after any save that's still going. `leaving` when the form is closing. */
  function save(form: HTMLFormElement, leaving = false) {
    const n = now.current;
    window.clearTimeout(n.timer);
    // On leaving, what was saved before is saved once more, so that other pages hear of it.
    if (!(n.changed || (leaving && n.saved)) || n.held || n.stopped) return;
    n.changed = false;
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? "");
    const written = { leaving, mailboxId: field("mailbox"), threadId, to: field("to"), cc: field("cc"), bcc: field("bcc"), subject: field("subject"), text: field("text"), attachments: data.getAll("attachment").map(String) };
    n.last = n.last.then(async () => {
      if (n.stopped) return;
      // Only now, as the save before this one may just have been answered. One that wasn't answered may have arrived, so its version is tried again.
      const { id, ...which } = keyOf();
      const body = JSON.stringify({ ...which, ...written });
      try {
        const answer = await fetch(`/api/mail/drafts/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive: body.length * 3 < KEEPALIVE_MAX });
        if (answer.ok) {
          n.exists = n.saved = true;
          revs.current.push(which.rev);
          key.current = { id, rev: token("r"), seen: which.rev };
          return setStatus({ text: "Saved in Drafts." });
        }
        const { error } = (await answer.json().catch(() => ({}))) as { error?: string };
        // Someone's own newer version is there, so this one stays out of its way.
        if (answer.status === 409) n.stopped = true;
        setStatus({ text: error ?? "This draft couldn't be saved.", problem: true });
      } catch {
        n.changed = true;
        setStatus({ text: "This draft isn't saved: the server can't be reached. It will be tried again when you change something.", problem: true });
      }
    });
  }

  function changed() {
    const n = now.current;
    n.changed = true;
    window.clearTimeout(n.timer);
    if (!n.stopped) n.timer = window.setTimeout(() => root.current && save(root.current.closest("form")!), PAUSE_MS);
  }

  const latest = useRef(save);
  latest.current = save;
  useEffect(() => {
    const form = root.current!.closest("form")!;
    const onHide = () => document.visibilityState === "hidden" && latest.current(form);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      latest.current(form, true);
    };
  }, []);

  // The undoing bar's countdown.
  useEffect(() => {
    if (!undo) return;
    setTick(Date.now());
    const timer = window.setInterval(() => setTick(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [undo]);

  function editMessage(edit: SelectionEdit) {
    setText(edit.text);
    changed();
    requestAnimationFrame(() => {
      const el = messageRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    });
  }

  function formatAs(kind: ComposeFormat) {
    const el = messageRef.current;
    if (!el) return;
    let url: string | undefined;
    if (kind === "link") {
      const asked = window.prompt("Link address", "https://");
      if (!asked) return;
      url = asked;
    }
    editMessage(applyFormat(kind, text, el.selectionStart, el.selectionEnd, url));
  }

  function insertTemplate(id: string) {
    const chosen = snippets?.find((s) => s.id === id);
    if (!chosen) return;
    const el = messageRef.current;
    editMessage(insertSnippet(text, chosen.body, el ? { start: el.selectionStart, end: el.selectionEnd } : undefined));
    if (!threadId) {
      const nextSubject = snippetSubject(chosen.subject, true);
      if (nextSubject) setSubject(nextSubject);
    }
    setSnippetId("");
  }

  function changeMailbox(id: string) {
    const nextSignature = signatureFor(id);
    setMailbox(id);
    if (includeSignature && nextSignature !== activeSignature) {
      setText((prev) => {
        const without = activeSignature ? removeSignature(prev, activeSignature) : prev;
        return nextSignature ? appendSignature(without, nextSignature) : without;
      });
      changed();
    }
  }

  function toggleIncludeSignature(on: boolean) {
    setIncludeSignature(on);
    setText((prev) => toggleSignature(prev, activeSignature, on));
    changed();
  }

  /** Waits out the undo window before the message goes to the server. */
  function waitForUndo(): Promise<"send" | "undo"> {
    return new Promise((resolve) => {
      const deadline = undoDeadline(Date.now());
      let settled = false;
      let timer = 0;
      const finish = (choice: "send" | "undo") => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (undoPending.current?.finish === finish) undoPending.current = null;
        setUndo(null);
        resolve(choice);
      };
      timer = window.setTimeout(() => finish("send"), UNDO_SEND_MS);
      undoPending.current = { finish };
      setUndo({ deadline });
    });
  }

  /** Sends it once any save has finished, so a late one can't bring the draft back. */
  async function send(data: FormData) {
    const n = now.current;
    skipDone.current = false;
    const immediate = !String(data.get("sendPreset") ?? "") && !String(data.get("sendAt") ?? "");
    n.held = true;
    window.clearTimeout(n.timer);
    await n.last;
    if (immediate) {
      setStatus({ text: "Sending…" });
      const choice = await waitForUndo();
      if (choice === "undo") {
        n.held = false;
        skipDone.current = true;
        setStatus({ text: "Sending undone. Your message is still here." });
        changed();
        return {};
      }
    }
    const k = keyOf();
    data.set("draft", k.id);
    data.set("rev", k.rev);
    if (k.seen) data.set("seen", k.seen);
    const carryOn = () => {
      n.held = false;
      changed();
    };
    try {
      const result = await compose(threadId, data);
      if (result?.error) carryOn();
      return result;
    } catch (e) {
      // A redirect comes this way too: it was sent.
      if (e instanceof TypeError) carryOn();
      throw e;
    }
  }

  async function discard() {
    const n = now.current;
    const data = new FormData(root.current!.closest("form")!);
    const files = data.getAll("attachment").map(String);
    const written = n.exists || files.length > 0 || String(data.get("text")).trim() !== "";
    if (written && !window.confirm("Throw away this draft?")) return;
    n.held = true;
    window.clearTimeout(n.timer);
    await n.last;
    const { id, ...which } = keyOf();
    // In a window that's behind, the newer draft isn't this one's to throw away.
    if (n.exists && !n.stopped) {
      const gone = await fetch(`/api/mail/drafts/${id}?${new URLSearchParams(which)}`, { method: "DELETE" }).catch(() => null);
      if (!gone?.ok) {
        n.held = false;
        if (gone?.status === 409) {
          n.stopped = true;
          return setStatus({ text: ((await gone.json().catch(() => ({}))) as { error?: string }).error ?? "This draft was changed in another window.", problem: true });
        }
        return setStatus({ text: "The draft couldn't be thrown away. Check your connection and try again.", problem: true });
      }
    }
    if (!n.stopped) files.forEach(takeBack);
    if (onDone) {
      onDone(id, revs.current);
      router.refresh();
    } else router.push("/mail");
  }

  const undoNow = undo ? undoWindow(undo.deadline, tick) : null;

  return (
    <ActionForm
      action={send}
      className={threadId ? "fields block" : "fields"}
      onInput={changed}
      onDone={() => {
        if (skipDone.current) {
          skipDone.current = false;
          return;
        }
        onDone?.(keyOf().id, revs.current);
      }}
    >
      {boxes ? (
        <label>
          From
          <select name="mailbox" value={mailbox} onChange={(e) => changeMailbox(e.target.value)}>
            {boxes.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="mailbox" value={start.mailboxId} />
      )}
      <label>
        To
        <input name="to" defaultValue={start.to} list={contacts && "addresses"} autoFocus={!threadId && !start.to} autoComplete="off" placeholder="Separate several with commas" />
      </label>
      {contacts && (
        <datalist id="addresses">
          {contacts.map((c) => (
            <option key={c.id} value={c.email}>
              {c.name}
            </option>
          ))}
        </datalist>
      )}
      <div className="fields__row">
        <label>
          Cc
          <input name="cc" defaultValue={start.cc} list={contacts && "addresses"} autoComplete="off" />
        </label>
        <label>
          Bcc
          <input name="bcc" defaultValue={start.bcc} list={contacts && "addresses"} autoComplete="off" title="The others who get this message won't see these people" />
        </label>
      </div>
      {threadId ? (
        <input type="hidden" name="subject" value="" />
      ) : (
        <label>
          Subject
          <input name="subject" maxLength={500} value={subject} onChange={(e) => setSubject(e.target.value)} autoComplete="off" autoFocus={!!start.to} />
        </label>
      )}
      <div className="mail-compose__field">
        <label htmlFor="mail-message">Message</label>
        <div className="mail-compose__toolbar" role="toolbar" aria-label="Formatting">
          {FORMATS.map((f) => (
            <button key={f.id} type="button" className="quiet" disabled={preview} aria-label={f.label} title={f.label} onMouseDown={(e) => e.preventDefault()} onClick={() => formatAs(f.id)}>
              {f.id === "bold" ? <strong>{f.mark}</strong> : f.id === "italic" ? <em>{f.mark}</em> : f.mark}
            </button>
          ))}
          {snippets && snippets.length > 0 && (
            <select className="mail-compose__snippets" aria-label="Insert template" value={snippetId} disabled={preview} onChange={(e) => insertTemplate(e.target.value)}>
              <option value="">Insert template…</option>
              {snippets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                  {s.shortcut ? ` (${s.shortcut})` : ""}
                  {s.subject && !threadId ? ` — ${s.subject}` : ""}
                </option>
              ))}
            </select>
          )}
          <span className="mail-compose__toggle">
            <button type="button" className={!preview ? "quiet tick tick--on" : "quiet tick"} aria-pressed={!preview} onClick={() => setPreview(false)}>
              Write
            </button>
            <button type="button" className={preview ? "quiet tick tick--on" : "quiet tick"} aria-pressed={preview} onClick={() => setPreview(true)}>
              Preview
            </button>
          </span>
        </div>
        {preview ? (
          <>
            {text.trim() ? (
              <div className="mail-compose__preview" dangerouslySetInnerHTML={{ __html: markdownToHtml(text) }} />
            ) : (
              <p className="mail-compose__preview note">Nothing to preview yet.</p>
            )}
            <input type="hidden" name="text" value={text} />
          </>
        ) : (
          <textarea
            ref={messageRef}
            id="mail-message"
            name="text"
            rows={threadId ? 8 : 12}
            required
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoFocus={!!threadId && !draft}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
        )}
      </div>
      {activeSignature && (
        <label className="check">
          <input type="checkbox" checked={includeSignature} onChange={(e) => toggleIncludeSignature(e.target.checked)} /> Include signature
        </label>
      )}
      <div className="mail-compose__row">
        <label>
          Send later
          <select name="sendPreset" value={sendChoice} onChange={(e) => setSendChoice(e.target.value)}>
            <option value="">Send now</option>
            {SEND_LATER.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
            <option value="custom">Choose a time…</option>
          </select>
        </label>
        {sendChoice === "custom" && (
          <label>
            Send at
            <input type="datetime-local" name="sendAt" required />
          </label>
        )}
      </div>
      <details className="mail-compose__more">
        <summary>Remind me if no reply</summary>
        <div className="mail-compose__row">
          <label>
            Reminder
            <select name="remindPreset" value={remindChoice} onChange={(e) => setRemindChoice(e.target.value)}>
              <option value="">No reminder</option>
              {FOLLOW_UP_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
              <option value="custom">Choose a time…</option>
            </select>
          </label>
          {remindChoice === "custom" && (
            <label>
              Remind at
              <input type="datetime-local" name="remindAt" required />
            </label>
          )}
        </div>
      </details>
      <Attach start={start.attachments} onChange={changed} />
      {undo && undoNow && (
        <div className="mail-undo" role="status" aria-live="polite">
          <div className="mail-undo__track" aria-hidden="true">
            <span className="mail-undo__bar" style={{ width: `${Math.round(undoNow.fraction * 100)}%` }} />
          </div>
          <span className="mail-undo__text">Sending in {undoNow.remainingSeconds}s</span>
          <button type="button" className="quiet" onClick={() => undoPending.current?.finish("undo")}>
            Undo
          </button>
          <button type="button" className="quiet" onClick={() => undoPending.current?.finish("send")}>
            Send now
          </button>
        </div>
      )}
      <div ref={root} className="inline">
        <button className="button--primary" disabled={!!undo}>
          {sendChoice ? "Schedule send" : "Send"}
        </button>
        <button type="button" onClick={() => void discard()}>
          Discard
        </button>
        <span className={status.problem ? "form-error" : "note"} role="status">
          {status.text}
        </span>
      </div>
    </ActionForm>
  );
}
