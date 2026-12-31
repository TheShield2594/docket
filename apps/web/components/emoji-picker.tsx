"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { findEmoji, loadEmoji, noRecent, onRecent, recentEmoji, rememberEmoji, withRecent, type Emoji, type EmojiGroup } from "../lib/emoji";

/** What this person uses most lately, filled up with the usual ones. The same on every device until they've used some. */
export const useFavourites = (n: number): string[] => withRecent(useSyncExternalStore(onRecent, recentEmoji, noRecent), n);

const GAP = 4;
/** Beside the button that opened it, and always inside the window. */
function place(box: HTMLElement, by: HTMLElement) {
  const b = by.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = box;
  const above = b.top - h - GAP;
  const top = above >= GAP ? above : Math.min(b.bottom + GAP, innerHeight - h - GAP);
  box.style.top = `${Math.max(GAP, top)}px`;
  box.style.left = `${Math.max(GAP, Math.min(b.right - w, innerWidth - w - GAP))}px`;
}

/** A button that opens every emoji there is, to search or look through. It closes once one is chosen. */
export function EmojiPicker({ label, onPick, className, disabled, children }: { label: string; onPick: (emoji: string) => void; className?: string; disabled?: boolean; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={button} type="button" className={className} disabled={disabled} popoverTarget={id} aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open}>
        {children}
      </button>
      <div
        ref={box}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className="emoji"
        onToggle={(e) => {
          const now = e.newState === "open";
          setOpen(now);
          if (now) place(e.currentTarget, button.current!);
        }}
      >
        {open && (
          <Choices
            onPick={(emoji) => {
              box.current?.hidePopover();
              rememberEmoji(emoji);
              onPick(emoji);
            }}
          />
        )}
      </div>
    </>
  );
}

function Choices({ onPick }: { onPick: (emoji: string) => void }) {
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const often = useFavourites(8);
  useEffect(() => {
    search.current?.focus();
    loadEmoji().then(setGroups, () => setFailed(true));
  }, []);
  const found = groups && q.trim() ? findEmoji(groups, q) : null;

  /** Arrows go through them all, up and down by a row. */
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(".emoji__list button")];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) {
      if (e.key !== "ArrowDown" || !all.length) return;
      e.preventDefault();
      return all[0]!.focus();
    }
    const here = all[at]!;
    let to: HTMLButtonElement | undefined;
    if (e.key === "ArrowRight") to = all[at + 1];
    else if (e.key === "ArrowLeft") to = all[at - 1];
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const down = e.key === "ArrowDown";
      const line = here.getBoundingClientRect();
      const next = (down ? all.slice(at + 1) : all.slice(0, at).reverse()).filter((b) => b.getBoundingClientRect().top !== line.top);
      const row = next[0]?.getBoundingClientRect().top;
      const near = (b: HTMLButtonElement) => Math.abs(b.getBoundingClientRect().left - line.left);
      to = next.slice(0, 30).filter((b) => b.getBoundingClientRect().top === row).sort((a, b) => near(a) - near(b))[0];
      if (!to && !down) {
        e.preventDefault();
        return search.current?.focus();
      }
    } else return;
    e.preventDefault();
    to?.focus();
  }

  const row = (list: Emoji[]) => (
    <div className="emoji__row">
      {list.map((e) => (
        <button key={e.emoji} type="button" tabIndex={-1} aria-label={e.name} title={e.name} onClick={() => onPick(e.emoji)}>
          {e.emoji}
        </button>
      ))}
    </div>
  );
  const names = new Map(groups?.flatMap((g) => g.emoji.map((e) => [e.emoji, e])));
  return (
    <div onKeyDown={onKeyDown} className="emoji__in">
      <input
        ref={search}
        type="search"
        value={q}
        aria-label="Search emoji"
        placeholder="Search emoji"
        autoComplete="off"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          // The box can be inside a form.
          e.preventDefault();
          if (found?.[0]) onPick(found[0].emoji);
        }}
      />
      <div className="emoji__list">
        {failed ? (
          <p className="form-error" role="alert">
            Couldn&apos;t load the emoji. Check your connection, then open this again.
          </p>
        ) : found ? (
          found.length ? row(found) : <p className="note">No emoji match that.</p>
        ) : (
          <>
            <section aria-label="Used lately">
              <h3>Used lately</h3>
              {row(often.map((e) => names.get(e) ?? { emoji: e, name: e, words: "" }))}
            </section>
            {groups?.map((g) => (
              <section key={g.name} aria-label={g.name}>
                <h3>{g.name}</h3>
                {row(g.emoji)}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

export const AddEmoji = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
    <path d="M13.6 7.2A6 6 0 1 1 8.8 2.4M5 9.4c.7 1.2 1.7 1.8 3 1.8s2.3-.6 3-1.8M12.5 1.5v4M10.5 3.5h4" />
    <path d="M5.9 6.3v.6M10.1 6.3v.6" strokeWidth="1.6" />
  </svg>
);
