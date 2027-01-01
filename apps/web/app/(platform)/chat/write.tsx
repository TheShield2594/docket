"use client";

import { useEffect, useRef } from "react";
import { ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { editMessage } from "./actions";

/** The box to write in, in the same part of the page as this. There's none on older messages, or in an archived channel. */
const sendBox = (from: Element | null) => from?.closest("section")?.querySelector<HTMLFormElement>("form.send") ?? null;

/** Puts what a message says in the box to write in, to answer it. */
export function Quote({ text }: { text: string }) {
  return (
    <button type="button" className="linky" onClick={(e) => sendBox(e.currentTarget)?.dispatchEvent(new CustomEvent("quote", { detail: text }))}>
      Quote
    </button>
  );
}

/** Changes a message in place. Enter saves, and Escape leaves it as it was. */
export function Edit({ id, body }: { id: string; body: string }) {
  const box = useRef<HTMLDetailsElement>(null);
  const close = () => {
    const form = sendBox(box.current);
    box.current!.open = false;
    form?.querySelector("textarea")?.focus();
  };
  return (
    <details
      ref={box}
      name="message-menu"
      data-edit={id}
      onToggle={(e) => {
        const text = e.currentTarget.open && e.currentTarget.querySelector("textarea");
        if (!text) return;
        text.focus();
        text.setSelectionRange(text.value.length, text.value.length);
        text.scrollIntoView({ block: "nearest" });
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !box.current?.open) return;
        e.preventDefault();
        box.current.querySelector("form")?.reset();
        close();
      }}
    >
      <summary>Edit</summary>
      <ActionForm action={editMessage.bind(null, id)} className="fields" onDone={close} key={body}>
        <MentionInput name="body" label="Message" defaultValue={body} rows={Math.min(12, Math.max(3, body.split("\n").length + 1))} required enterSends />
        <button>Save</button>
      </ActionForm>
    </details>
  );
}

/** In an empty box, the up arrow opens your last message to change it. Goes inside the form. */
export function EditLast() {
  const here = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const form = here.current?.closest("form");
    const up = (e: KeyboardEvent) => {
      const at = e.target;
      if (e.key !== "ArrowUp" || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.isComposing || !(at instanceof HTMLTextAreaElement) || at.value) return;
      // IDs go up with time. A reply further up may be newer than the last message.
      const mine = [...(form?.closest("section")?.querySelectorAll<HTMLDetailsElement>("details[data-edit]") ?? [])];
      if (!mine.length) return;
      const last = mine.reduce((a, b) => (b.dataset.edit! > a.dataset.edit! ? b : a));
      e.preventDefault();
      last.open = true;
    };
    form?.addEventListener("keydown", up);
    return () => form?.removeEventListener("keydown", up);
  }, []);
  return <span ref={here} hidden />;
}
