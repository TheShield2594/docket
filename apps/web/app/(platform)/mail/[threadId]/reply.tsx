"use client";

import { useRef, useState } from "react";
import { ActionForm } from "@/components/forms";
import { Attach } from "../attach";

export function Reply({ action, mailboxId, to, cc }: { action: (data: FormData) => Promise<{ error?: string }>; mailboxId: string; to: string; cc: string }) {
  const [open, setOpen] = useState<"one" | "all" | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  if (!open)
    return (
      <p className="inline">
        <button type="button" className="button--primary" data-hotkey="r" onClick={() => setOpen("one")}>
          Reply
        </button>
        {cc && (
          <button type="button" onClick={() => setOpen("all")}>
            Reply to all
          </button>
        )}
      </p>
    );
  return (
    <ActionForm action={action} className="fields block" onDone={() => setOpen(null)}>
      <input type="hidden" name="mailbox" value={mailboxId} />
      <input type="hidden" name="subject" value="" />
      <label>
        To
        <input name="to" required defaultValue={to} autoComplete="off" />
      </label>
      <label>
        Cc
        <input name="cc" defaultValue={open === "all" ? cc : ""} autoComplete="off" />
      </label>
      <label>
        Message
        <textarea
          name="text"
          rows={8}
          required
          autoFocus
          ref={box}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </label>
      <Attach />
      <p className="inline">
        <button className="button--primary">Send</button>
        <button type="button" onClick={() => ((box.current?.value.trim() || box.current?.form?.elements.namedItem("attachment")) && !window.confirm("Throw away this reply?") ? undefined : setOpen(null))}>
          Cancel
        </button>
      </p>
    </ActionForm>
  );
}
