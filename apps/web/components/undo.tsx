"use client";

import { useEffect, useRef, useState } from "react";
import { isTypingTarget } from "@/lib/shortcuts";
import { reach } from "./forms";

type Result = { error?: string } | void;
interface Offer {
  text: string;
  /** Missing when there's no way back, and it only says what happened. */
  undo?: (() => Promise<Result>) | undefined;
}
const STAYS = 10_000;

/** Says what was just done, with a way to take it back. It outlives the list it was done in. */
export const offerUndo = (offer: Offer): void => void window.dispatchEvent(new CustomEvent<Offer>("undo-offer", { detail: offer }));

export function UndoToast() {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [error, setError] = useState<string>();
  const [held, setHeld] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    const on = (e: Event) => {
      setError(undefined);
      setOffer((e as CustomEvent<Offer>).detail);
    };
    window.addEventListener("undo-offer", on);
    return () => window.removeEventListener("undo-offer", on);
  }, []);
  useEffect(() => {
    if (!offer || held) return;
    const t = setTimeout(() => setOffer(null), STAYS);
    return () => clearTimeout(t);
  }, [offer, held]);

  const close = () => {
    setOffer(null);
    setHeld(false);
  };
  const undo = async () => {
    if (!offer?.undo || busy.current) return;
    busy.current = true;
    const failed = await reach(offer.undo).finally(() => (busy.current = false));
    // Something else may have been done while that was under way.
    if (failed?.error) setError(failed.error);
    else setOffer((now) => (now === offer ? null : now));
    if (!failed?.error) setHeld(false);
  };
  const latest = useRef(undo);
  latest.current = undo;
  const can = !!offer?.undo;
  useEffect(() => {
    if (!can) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.defaultPrevented || isTypingTarget(e.target as Element | null)) return;
      e.preventDefault();
      void latest.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [can]);

  return (
    <div className="toast" data-open={offer ? "" : undefined} onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <span role="status">{offer?.text}</span>
      {offer?.undo && (
        <button type="button" onClick={() => void undo()} title="Ctrl Z or ⌘Z">
          Undo
        </button>
      )}
      {offer && (
        <button type="button" className="quiet" onClick={close} aria-label="Close this message">
          Close
        </button>
      )}
      {offer && error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
