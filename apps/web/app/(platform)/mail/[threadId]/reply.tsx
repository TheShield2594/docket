"use client";

import { useState } from "react";
import type { MailSnippet } from "@platform/team/server";
import { ActionButton } from "@/components/forms";
import { forward } from "../actions";
import { ANSWERING } from "./others";
import { Write, type Started } from "../write";

/** Answers the conversation, or forwards its newest message. An answer that was started opens where it was left. */
export function Reply({
  threadId,
  mailboxId,
  newest,
  to,
  cc,
  draft,
  signature,
  snippets,
  writing = false,
}: {
  threadId: string;
  mailboxId: string;
  newest: string;
  to: string;
  cc: string;
  draft: Started | undefined;
  /** Opens ready to answer. */
  writing?: boolean;
  signature?: string | null;
  snippets?: Pick<MailSnippet, "id" | "title" | "shortcut" | "subject" | "body" | "shared">[];
}) {
  // The page can still have a draft that has just been sent or thrown away, but a newer version from another window stays.
  const [gone, setGone] = useState<{ id: string; revs: string[] }>();
  const kept = draft && gone?.id === draft.id && gone.revs.includes(draft.rev) ? undefined : draft;
  const [open, setOpen] = useState<"one" | "all" | null>(kept || writing ? "one" : null);
  if (open)
    return (
      <div {...{ [ANSWERING]: "" }}>
      <Write
        threadId={threadId}
        mailboxId={mailboxId}
        to={to}
        cc={open === "all" ? cc : ""}
        draft={kept}
        signature={signature}
        snippets={snippets}
        onDone={(id, revs) => {
          setGone({ id, revs });
          setOpen(null);
        }}
      />
      </div>
    );
  return (
    <div className="inline">
      <button type="button" className="button--primary" data-hotkey="r" onClick={() => setOpen("one")}>
        {kept ? "Go on with your draft" : "Reply"}
      </button>
      {cc && !kept && (
        <button type="button" onClick={() => setOpen("all")}>
          Reply to all
        </button>
      )}
      <ActionButton action={forward.bind(null, newest)} hotkey="f">
        Forward
      </ActionButton>
    </div>
  );
}
