"use client";

import { ASSIST_LABEL, type AssistAction } from "@platform/team/assistant-text";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { askAbout } from "@/app/(platform)/assistant/actions";
import { chosenText } from "@/lib/selection";
import { ActionForm } from "./forms";
import { openBeside } from "./split";

/** Asks the assistant about what's open, or what's selected in it. The answer opens beside this page if there's room. */
export function AssistMenu({ about, actions, push }: { about: { kind: string; id: string }; actions: AssistAction[]; push: boolean }) {
  const router = useRouter();
  const menu = useRef<HTMLDetailsElement>(null);
  const [selection, setSelection] = useState("");
  return (
    <details
      ref={menu}
      className={push ? "pop assist push" : "pop assist"}
      onToggle={(e) => e.currentTarget.open && setSelection(chosenText(e.currentTarget.closest(".chat__thread, .chat__main, .page")))}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !menu.current?.open) return;
        e.preventDefault();
        menu.current.open = false;
        menu.current.querySelector("summary")?.focus();
      }}
    >
      {/* Pressing it would otherwise take away what's selected before it's been read. */}
      <summary onMouseDown={(e) => e.preventDefault()}>Assistant</summary>
      <ActionForm
        className="pop__body assist__menu"
        aria-label="Ask the assistant"
        action={async (data) => {
          const { error, href } = await askAbout({ ...about, ...(selection ? { selection } : {}) }, data);
          if (!href) return error === undefined ? {} : { error };
          menu.current!.open = false;
          if (!openBeside(href)) router.push(href);
        }}
      >
        {selection ? (
          <p className="note">
            About what you&apos;ve selected: “{selection.trim().slice(0, 80)}
            {selection.trim().length > 80 && "…"}”{" "}
            <button type="button" className="linky" onClick={() => setSelection("")}>
              Use all of it instead
            </button>
          </p>
        ) : (
          <p className="note">About all of it. Select some words first to ask about only those.</p>
        )}
        {actions.map((a) => (
          <button key={a} name="action" value={a} formNoValidate>
            {ASSIST_LABEL[a]}
          </button>
        ))}
        <label>
          Or ask something
          <textarea name="question" rows={2} required maxLength={10_000} />
        </label>
        <button>Ask</button>
        <p className="note">What&apos;s open is sent to the AI provider. Nothing is changed or sent on unless you approve it.</p>
      </ActionForm>
    </details>
  );
}
