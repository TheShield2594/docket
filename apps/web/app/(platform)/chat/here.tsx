"use client";

import { useSyncExternalStore } from "react";

/** Who is active, asked for once a minute however many places show it. Null until the first answer: the page came with its own. */
let online: ReadonlySet<string> | null = null;
const shown = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

async function ask() {
  if (document.hidden) return;
  const res = await fetch("/api/chat/here").catch(() => null);
  if (!res?.ok || !shown.size) return;
  online = new Set((await res.json()) as string[]);
  shown.forEach((f) => f());
}
const again = () => void ask();
function subscribe(changed: () => void) {
  shown.add(changed);
  if (shown.size === 1) {
    timer = setInterval(again, 60_000);
    // Coming back to the page, or back online.
    window.addEventListener("team-live-open", again);
  }
  return () => {
    shown.delete(changed);
    if (shown.size) return;
    clearInterval(timer);
    window.removeEventListener("team-live-open", again);
    online = null;
  };
}

/** A dot for someone who has the app on their screen, or the words with `say`. */
export function Here({ id, active, say = false }: { id: string; /** When the page was made. */ active: boolean; say?: boolean }) {
  const now = useSyncExternalStore(subscribe, () => online?.has(id) ?? active, () => active);
  if (!now) return null;
  return (
    <span className="here">
      <span className="here__dot" aria-hidden="true" />
      <span className={say ? undefined : "sr-only"}>{say ? "Active now" : " (active now)"}</span>
    </span>
  );
}
