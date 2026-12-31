"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

/** The conversations, beside the messages. On a narrow screen there's no room for both, so a button shows them in place of the messages. */
export function Drawer({ unread, children }: { /** In conversations other than the one that's open. */ unread: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => setOpen(false), [path]);
  return (
    <>
      <button type="button" className="chat__switch" aria-expanded={open} aria-controls="conversations" onClick={() => setOpen(!open)}>
        {open ? "Back to messages" : "All conversations"}
        {!open && unread > 0 && (
          <span className="side__n">
            {unread}
            <span className="sr-only"> unread</span>
          </span>
        )}
      </button>
      <aside
        id="conversations"
        className={open ? "aside is-open" : "aside"}
        aria-label="Conversations"
        // Choosing the one that's open already goes nowhere, but should still show it.
        onClick={(e) => (e.target as Element).closest("a") && setOpen(false)}
      >
        {children}
      </aside>
    </>
  );
}
