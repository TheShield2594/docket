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
  // It stays while the pointer is over it, something in it has focus, or it's being undone.
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const [undoing, setUndoing] = useState<Offer | null>(null);
  const held = over || focused || undoing === offer;
  const busy = useRef<Offer | null>(null);
  const current = useRef(offer);
  current.current = offer;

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
    setError(undefined);
    setOver(false);
    setFocused(false);
  };
  const undo = async () => {
    if (!offer?.undo || busy.current === offer) return;
    busy.current = offer;
    setUndoing(offer);
    const failed = await reach(offer.undo).finally(() => {
      if (busy.current === offer) busy.current = null;
      setUndoing((now) => (now === offer ? null : now));
    });
    // Something else may have been done while that was under way. Then this one's outcome isn't about what's shown.
    if (current.current !== offer) return;
    if (failed?.error) setError(failed.error);
    else close();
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
    <div className="toast" data-open={offer ? "" : undefined} onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)} onFocus={() => setFocused(true)} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setFocused(false)}>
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
