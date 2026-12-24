"use client";

import type { DraftKey } from "@platform/team/server";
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

/** Writes a new mail or an answer. What's written is kept as a draft until it's sent or thrown away. */
export function Write({ boxes, mailboxId, threadId, contacts, to = "", cc = "", draft, onDone }: { boxes?: { id: string; label: string }[]; mailboxId: string; threadId?: string; contacts?: { id: string; name: string; email: string }[]; to?: string; cc?: string; draft?: Started | undefined; onDone?: (draftId: string, revs: string[]) => void }) {
  const router = useRouter();
  // As it was when this opened: the page refreshes while someone's writing, and what they've typed is newer.
  // Its draft too: one that turns up later is another window's, and not to be written over.
  const [opened] = useState(draft);
  const [start] = useState(() => ({ mailboxId, to, cc, bcc: "", subject: "", text: "", attachments: [] as Attached[], ...draft }));
  const [status, setStatus] = useState<{ text: string; problem?: boolean }>({ text: "" });
  const root = useRef<HTMLDivElement>(null);
  const key = useRef<DraftKey>(null);
  const now = useRef({ changed: false, saved: false, exists: !!opened, held: false, stopped: false, timer: 0, last: Promise.resolve() });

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

  /** Sends it once any save has finished, so a late one can't bring the draft back. */
  async function send(data: FormData) {
    const n = now.current;
    n.held = true;
    window.clearTimeout(n.timer);
    await n.last;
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

  return (
    <ActionForm action={send} className={threadId ? "fields block" : "fields"} onInput={changed} onDone={() => onDone?.(keyOf().id, revs.current)}>
      {boxes ? (
        <label>
          From
          <select name="mailbox" defaultValue={start.mailboxId}>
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
          <input name="subject" maxLength={500} defaultValue={start.subject} autoComplete="off" autoFocus={!!start.to} />
        </label>
      )}
      <label>
        Message
        <textarea
          name="text"
          rows={threadId ? 8 : 12}
          required
          defaultValue={start.text}
          autoFocus={!!threadId && !draft}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </label>
      <Attach start={start.attachments} onChange={changed} />
      <div ref={root} className="inline">
        <button className="button--primary">Send</button>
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
