"use client";

import { useState } from "react";

/** Something to take elsewhere. Shown as well as copied, as a browser can refuse to copy. */
export function CopyText({ label, text, button, rows }: { label: string; text: string; button: string; rows: number }) {
  const [said, setSaid] = useState("");
  return (
    <>
      <textarea aria-label={label} readOnly rows={rows} value={text} onFocus={(e) => e.currentTarget.select()} />
      <p>
        <button
          type="button"
          onClick={() =>
            // There's no clipboard at all away from HTTPS.
            void Promise.resolve()
              .then(() => navigator.clipboard.writeText(text))
              .then(
                () => setSaid("Copied."),
                () => setSaid("Couldn't copy it. Select the text and copy it yourself."),
              )
          }
        >
          {button}
        </button>{" "}
        <span role="status" className="note">
          {said}
        </span>
      </p>
    </>
  );
}
