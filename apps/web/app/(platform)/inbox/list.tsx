"use client";

import type { InboxItem } from "@platform/team/server";
import { reach } from "@/components/forms";
import { groupInbox, INBOX_SNOOZE_PRESETS, isInteractiveTarget, matchInboxKey, moveActive, toggleAll, toggleSelected, type InboxSnoozePreset } from "@/lib/inbox-triage";
import { pendingShortcutPrefix, shortcutsEnabled } from "@/lib/shortcuts";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { setDone, setRead, snoozeInbox } from "./actions";
import { Beside } from "./beside";
import { InboxRow } from "./row";
import { several, undoable } from "./undoable";

/** Wide enough for a record beside the list. */
const WIDE = "(min-width: 1200px)";
const onWide = (then: () => void) => {
  const m = window.matchMedia(WIDE);
  m.addEventListener("change", then);
  return () => m.removeEventListener("change", then);
};

/** Rows with checkboxes, bulk actions and keyboard-first triage, and the chosen one's record beside them. */
export function InboxList({ items, tz, now, done, snoozed, canEdit, empty }: { items: InboxItem[]; tz: string; now: Date; done: boolean; snoozed: boolean; canEdit: boolean; /** Said when there's nothing. */ empty: string }) {
  const [chosen, setChosen] = useState<string[]>([]);
  /** The active row, and where it was: when it goes, the one that takes its place is next. */
  const [at, setAt] = useState({ id: items[0]?.id, index: 0 });
  const wide = useSyncExternalStore(onWide, () => window.matchMedia(WIDE).matches, () => false);
  const beside = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const ids = items.map((n) => n.id);
  const idSet = new Set(ids);
  const selected = chosen.filter((id) => idSet.has(id));
  const kept = ids.indexOf(at.id ?? "");
  const active = kept >= 0 ? kept : Math.min(at.index, items.length - 1);
  const activate = (index: number) => setAt({ id: ids[index], index });
  // Remembered as the list changes around it.
  useEffect(() => {
    if (active >= 0 && (at.id !== ids[active] || at.index !== active)) setAt({ id: ids[active], index: active });
  });
  const allSelected = items.length > 0 && selected.length === items.length;

  const run = useCallback(
    (action: () => Promise<{ error?: string } | void>) =>
      start(async () => {
        setError(undefined);
        const result = await reach(action);
        setError(result?.error);
      }),
    [start],
  );

  const showRow = (index: number) => {
    const next = items[index];
    if (!next) return;
    const row = rowRefs.current.get(next.id);
    row?.scrollIntoView({ block: "nearest" });
    // Whoever is on a row's link stays on one.
    if (document.activeElement?.closest("a.row__main")) row?.querySelector<HTMLElement>("a.row__main")?.focus({ preventScroll: true });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (pendingShortcutPrefix()) return;
      const target = e.target as HTMLElement | null;
      const onRow = Boolean(target?.closest("[data-row] a.row__main"));
      // The link opens by itself.
      if (e.key === "Enter" && onRow) return;
      const action = matchInboxKey({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        defaultPrevented: e.defaultPrevented,
        typing: !onRow && Boolean(target && isInteractiveTarget(target)),
        keysOn: shortcutsEnabled(),
      });
      if (action.type === "none") return;
      e.preventDefault();
      e.stopPropagation();
      const activeItem = active >= 0 ? items[active] : undefined;
      const targets = selected.length ? selected : activeItem ? [activeItem.id] : [];

      if (action.type === "move") {
        if (!items.length) return;
        const next = moveActive(active, action.delta, items.length);
        activate(next);
        showRow(next);
        return;
      }
      if (action.type === "select") {
        if (!activeItem) return;
        setChosen((prev) => toggleSelected(prev.filter((id) => idSet.has(id)), activeItem.id));
        return;
      }
      if (action.type === "clear") {
        setChosen([]);
        return;
      }
      if (action.type === "open") {
        if (!activeItem) return;
        rowRefs.current.get(activeItem.id)?.querySelector<HTMLElement>("a.row__main")?.click();
        return;
      }
      if (!targets.length || pending) return;
      if (action.type === "toggleDone") {
        run(undoable(several(targets.length, done ? "Moved back" : "Marked done"), () => setDone(targets, !done)));
        return;
      }
      if (action.type === "toggleUnread") {
        const allRead = targets.every((id) => Boolean(items.find((n) => n.id === id)?.readAt));
        run(undoable(several(targets.length, allRead ? "Marked unread" : "Marked read"), () => setRead(targets, !allRead)));
        return;
      }
      if (action.type === "snooze") {
        run(undoable(several(targets.length, "Snoozed"), () => snoozeInbox(targets, action.preset)));
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [active, done, idSet, items, pending, run, selected]);

  const snoozeChosen = (preset: string) => {
    if (!preset || !selected.length) return;
    run(undoable(several(selected.length, "Snoozed"), () => snoozeInbox(selected, preset as InboxSnoozePreset)));
  };

  if (!items.length)
    return (
      <div className="empty">
        <p>{empty}</p>
      </div>
    );
  let index = -1;
  return (
    <div className="inbox">
      <div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="under hint">
        <kbd>j</kbd> <kbd>k</kbd> move, <kbd>x</kbd> choose, <kbd>o</kbd> or <kbd>Enter</kbd> open, <kbd>e</kbd> {done ? "move back" : "done"}, <kbd>u</kbd> read/unread, <kbd>h</kbd> snooze until tomorrow, <kbd>Esc</kbd> clear
      </p>
      <div className="several">
        <label className="several__all">
          <input
            type="checkbox"
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = selected.length > 0 && !allSelected;
            }}
            onChange={(e) => setChosen(toggleAll(selected, ids))}
          />
          <span aria-live="polite">{selected.length ? `${selected.length} chosen` : "Choose all"}</span>
        </label>
        {selected.length > 0 && (
          <div className="several__acts" role="group" aria-label="Do to the chosen notifications">
            <button type="button" className="quiet" disabled={pending} onClick={() => run(undoable(several(selected.length, done ? "Moved back" : "Marked done"), () => setDone(selected, !done)))}>
              {done ? "Move back" : "Mark done"}
            </button>
            <button type="button" className="quiet" disabled={pending} onClick={() => run(undoable(several(selected.length, "Marked read"), () => setRead(selected, true)))}>
              Mark read
            </button>
            <button type="button" className="quiet" disabled={pending} onClick={() => run(undoable(several(selected.length, "Marked unread"), () => setRead(selected, false)))}>
              Mark unread
            </button>
            <select
              aria-label="Snooze chosen"
              value=""
              disabled={pending}
              onChange={(e) => {
                const value = e.target.value;
                e.currentTarget.value = "";
                snoozeChosen(value);
              }}
            >
              <option value="" disabled>
                Snooze…
              </option>
              {INBOX_SNOOZE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <button type="button" className="quiet" disabled={pending} onClick={() => setChosen([])}>
              Clear selection
            </button>
          </div>
        )}
        {!selected.length && !done && !snoozed && items.length > 1 && (
          <button type="button" className="quiet push" disabled={pending} onClick={() => run(undoable(several(ids.length, "Marked done"), () => setDone(ids, true)))}>
            Mark all {items.length} done
          </button>
        )}
      </div>
      {groupInbox(items, tz, now, done).map((g, at) => (
        <section key={`${g.label}${at}`} className="group" aria-labelledby={`inbox-${at}`}>
          <h2 id={`inbox-${at}`}>
            {g.label} <span className="count">{g.items.length}</span>
          </h2>
          <ul className="rows">
            {g.items.map((n) => {
              const i = ++index;
              return (
                <InboxRow
                  key={n.id}
                  n={n}
                  tz={tz}
                  done={done}
                  snoozed={snoozed}
                  canEdit={canEdit}
                  active={i === active}
                  selected={selected.includes(n.id)}
                  onActivate={() => activate(i)}
                  // Hidden while the window is split.
                  onPreview={() => Boolean(beside.current?.checkVisibility())}
                  onToggleSelect={(id) => setChosen((prev) => toggleSelected(prev.filter((x) => idSet.has(x)), id))}
                  rowRef={(el) => {
                    if (el) rowRefs.current.set(n.id, el);
                    else rowRefs.current.delete(n.id);
                  }}
                />
              );
            })}
          </ul>
        </section>
      ))}
      </div>
      <div ref={beside} className="inbox__side">
        <Beside n={items[active]} wanted={wide} canEdit={canEdit} done={done} />
      </div>
    </div>
  );
}
