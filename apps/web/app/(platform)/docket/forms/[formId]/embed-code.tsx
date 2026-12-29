"use client";

import { useState } from "react";

/** The code to paste into another site. Shown as well as copied, as a browser can refuse to copy. */
export function EmbedCode({ code }: { code: string }) {
  const [said, setSaid] = useState("");
  return (
    <>
      <textarea aria-label="Code to paste" readOnly rows={8} value={code} onFocus={(e) => e.currentTarget.select()} />
      <p>
        <button
          type="button"
          onClick={() =>
            // There's no clipboard at all away from HTTPS.
            void Promise.resolve()
              .then(() => navigator.clipboard.writeText(code))
              .then(
                () => setSaid("Copied."),
                () => setSaid("Couldn't copy it. Select the text and copy it yourself."),
              )
          }
        >
          Copy the code
        </button>{" "}
        <span role="status" className="note">
          {said}
        </span>
      </p>
    </>
  );
}
