"use client";

import { useState, useTransition } from "react";
import { myFreeTimes } from "../actions";

/** Shows the text as well as copying it, as a browser can refuse to copy, and people may want to change it first. */
export function CopyTimes() {
  const [pending, start] = useTransition();
  const [found, setFound] = useState<Awaited<ReturnType<typeof myFreeTimes>>>();
  const [copied, setCopied] = useState(false);
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false));
  return (
    <div className="stack" aria-live="polite">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const f = await myFreeTimes().catch(() => ({ error: "Couldn't reach the server. Check your connection and try again." }));
            setFound(f);
            if ("text" in f) await copy(f.text);
          })
        }
      >
        Copy my free times
      </button>
      {found && "error" in found && <p className="form-error">{found.error}</p>}
      {found && "text" in found && (
        <>
          <textarea key={found.text} aria-label="Your free times" rows={found.text.split("\n").length + 1} defaultValue={found.text} onFocus={(e) => e.currentTarget.select()} />
          <p className="note">{copied ? "Copied." : "Couldn't copy it. Select the text and copy it yourself."}</p>
        </>
      )}
    </div>
  );
}
