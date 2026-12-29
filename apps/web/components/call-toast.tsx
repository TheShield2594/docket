"use client";

import { useEffect, useState } from "react";
import { paneParent } from "./split";
import type { LiveDetail } from "./shell";

const STAYS = 45_000;

/** Says that someone started a call in one of this person's conversations, or asked them to join. It makes no sound. */
export function CallToast() {
  const [call, setCall] = useState<{ id: string; by: string; where: string | null }>();
  useEffect(() => {
    // The other half of a split window says it.
    if (paneParent()) return;
    const heard = (e: Event) => {
      const { topic, id, data } = (e as CustomEvent<LiveDetail>).detail;
      if (topic !== "calls" || !id || !data) return;
      const { by, where } = JSON.parse(data) as { by: string; where: string | null };
      setCall({ id, by, where });
    };
    window.addEventListener("team-live", heard);
    return () => window.removeEventListener("team-live", heard);
  }, []);
  useEffect(() => {
    if (!call) return;
    const t = setTimeout(() => setCall(undefined), STAYS);
    return () => clearTimeout(t);
  }, [call]);
  return (
    <div className="toast toast--call" role="status" data-open={call ? "" : undefined}>
      {call && (
        <>
          <span>
            {call.where ? `${call.by} is in a call in ${call.where}.` : `${call.by} is calling you.`}
          </span>
          <a href={`/call/${call.id}`} target="_blank" rel="noopener" className="button" onClick={() => setCall(undefined)}>
            Join<span className="sr-only"> (opens in a new tab)</span>
          </a>
          <button type="button" className="quiet" onClick={() => setCall(undefined)}>
            Not now
          </button>
        </>
      )}
    </div>
  );
}
