"use client";

import type { NoteAnchor } from "@platform/team/note-anchor";
import { plainText } from "@platform/team/text";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { editComment, removeComment } from "@/app/(platform)/comment-actions";
import { ActionButton, ActionForm } from "./forms";
import { MentionInput } from "./mention-input";

/** What someone said, and for whoever said it, ways to change it. `children` is it formatted. */
export function Comment({ id, body, mine, hasAnswers, children }: { id: string; body: string; mine: boolean; hasAnswers: boolean; children: ReactNode }) {
  const [editing, setEditing] = useState(false);
  if (!editing)
    return (
      <>
        {children}
        {mine && (
          <p className="talk__acts">
            <button type="button" className="linky" onClick={() => setEditing(true)}>
              Edit
            </button>
            <ActionButton className="linky" action={() => removeComment(id)} confirm={hasAnswers ? "Delete what you wrote? The answers to it stay." : "Delete this comment? You can't get it back."}>
              Delete
            </ActionButton>
          </p>
        )}
      </>
    );
  return (
    <ActionForm action={editComment.bind(null, id)} onDone={() => setEditing(false)} className="talk__write">
      <MentionInput name="body" label="Your comment" defaultValue={body} rows={3} required autoFocus />
      <div className="inline">
        <button>Save</button>
        <button type="button" className="quiet" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
    </ActionForm>
  );
}

export function Answer({ to, comment }: { to: string; comment: (data: FormData) => Promise<{ error?: string }> }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="linky" onClick={() => setOpen(true)}>
        Reply
      </button>
    );
  return (
    <ActionForm action={comment} onDone={() => setOpen(false)} className="talk__write">
      <input type="hidden" name="parent" value={to} />
      <MentionInput name="body" label="Reply" placeholder="Reply…" rows={2} required autoFocus />
      <div className="inline">
        <button>Reply</button>
        <button type="button" className="quiet" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </ActionForm>
  );
}

/** Asks the editor on this page to show the part of the note a discussion is about. */
export const SHOW_ANCHOR = "show-anchor";

export function About({ id, quote, gone }: { id: string; quote: string; gone: boolean }) {
  const text = plainText(quote, 200);
  if (gone)
    return (
      <div className="talk__about is-gone">
        <q>{text}</q>
        <p className="note">This part of the note has been deleted.</p>
      </div>
    );
  return (
    <button type="button" className="talk__about" title="Show it in the note" onClick={() => window.dispatchEvent(new CustomEvent(SHOW_ANCHOR, { detail: id }))}>
      <q>{text}</q>
    </button>
  );
}

/** In the form for a new comment: the part of the note it will be about, once that's chosen in the editor. */
export function AnchorField() {
  const [anchor, setAnchor] = useState<NoteAnchor | null>(null);
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = place.current?.closest("form");
    if (!form) return;
    const onAnchor = (e: Event) => {
      setAnchor((e as CustomEvent<NoteAnchor>).detail);
      form.querySelector("textarea")?.focus();
    };
    const onReset = () => setAnchor(null);
    const onRestore = (e: Event) => {
      const sent = (e as CustomEvent<FormData>).detail.get("anchor");
      if (sent) setAnchor((now) => now ?? (JSON.parse(String(sent)) as NoteAnchor));
    };
    form.addEventListener("anchor", onAnchor);
    form.addEventListener("reset", onReset);
    form.addEventListener("restore", onRestore);
    return () => {
      form.removeEventListener("anchor", onAnchor);
      form.removeEventListener("reset", onReset);
      form.removeEventListener("restore", onRestore);
    };
  }, []);
  return (
    <div ref={place} className="talk__anchor" hidden={!anchor}>
      {anchor && (
        <>
          <span className="sr-only">About: </span>
          <q>{plainText(anchor.quote, 200)}</q>
          <input type="hidden" name="anchor" value={JSON.stringify(anchor)} />
          <button type="button" className="linky" onClick={() => setAnchor(null)}>
            Not about this
          </button>
        </>
      )}
    </div>
  );
}
