"use client";

import { useEffect, useState } from "react";

/** A line to run, with a button that copies it. */
export function Command({ what, line }: { what: string; line: string }) {
  const [said, setSaid] = useState<"Copied" | "Select it to copy" | null>(null);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 2500);
    return () => clearTimeout(t);
  }, [said]);
  // Browsers only let a page write to the clipboard over HTTPS, or on localhost.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      setSaid("Copied");
    } catch {
      setSaid("Select it to copy");
    }
  };
  return (
    <>
      <span className="w-steps__what">{what}</span>
      <span className="w-steps__line">
        <code>{line}</code>
        <button type="button" onClick={copy} aria-label={`Copy: ${what}`}>
          Copy
        </button>
      </span>
      <span className="w-steps__said" role="status">
        {said}
      </span>
    </>
  );
}
