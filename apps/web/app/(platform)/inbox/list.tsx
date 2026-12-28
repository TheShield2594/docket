"use client";

import type { InboxItem } from "@platform/team/server";
import { reach } from "@/components/forms";
import { INBOX_SNOOZE_PRESETS, isInteractiveTarget, matchInboxKey, moveActive, toggleAll, toggleSelected, type InboxSnoozePreset } from "@/lib/inbox-triage";
import { pendingShortcutPrefix, shortcutsEnabled } from "@/lib/shortcuts";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { setDone, setRead, snoozeInbox } from "./actions";
import { InboxRow } from "./row";

/** Rows with checkboxes, bulk actions and keyboard-first triage. */
export function InboxList({ items, tz, done, snoozed }: { items: InboxItem[]; tz: string; done: boolean; snoozed: boolean }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const ids = items.map((n) => n.id);
  const idSet = new Set(ids);
  const selected = chosen.filter((id) => idSet.has(id));
  const active = items.length ? Math.min(Math.max(activeIndex, 0), items.length - 1) : -1;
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
    rowRefs.current.get(next.id)?.scrollIntoView({ block: "nearest" });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (pendingShortcutPrefix()) return;
      const target = e.target as HTMLElement | null;
      const action = matchInboxKey({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        defaultPrevented: e.defaultPrevented,
        typing: Boolean(target && isInteractiveTarget(target)),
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
        setActiveIndex(next);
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
        rowRefs.current.get(activeItem.id)?.querySelector<HTMLElement>("a[href]")?.click();
        return;
      }
      if (!targets.length || pending) return;
      if (action.type === "toggleDone") {
        run(() => setDone(targets, !done));
        return;
      }
      if (action.type === "toggleUnread") {
        const allRead = targets.every((id) => Boolean(items.find((n) => n.id === id)?.readAt));
        run(() => setRead(targets, !allRead));
        return;
      }
      if (action.type === "snooze") {
        run(() => snoozeInbox(targets, action.preset));
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [active, done, idSet, items, pending, run, selected]);

  const snoozeChosen = (preset: string) => {
    if (!preset || !selected.length) return;
    run(() => snoozeInbox(selected, preset as InboxSnoozePreset));
  };

  return (
    <div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="under hint">
        <kbd>j</kbd> <kbd>k</kbd> move, <kbd>x</kbd> choose, <kbd>o</kbd> open, <kbd>e</kbd> {done ? "move back" : "done"}, <kbd>u</kbd> read/unread, <kbd>h</kbd> snooze until tomorrow, <kbd>Esc</kbd> clear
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
            <button type="button" className="quiet" disabled={pending} onClick={() => run(() => setDone(selected, true))}>
              Mark done
            </button>
            <button type="button" className="quiet" disabled={pending} onClick={() => run(() => setRead(selected, true))}>
              Mark read
            </button>
            <button type="button" className="quiet" disabled={pending} onClick={() => run(() => setRead(selected, false))}>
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
      </div>
      <ul className="rows">
        {items.map((n, i) => (
          <InboxRow
            key={n.id}
            n={n}
            tz={tz}
            done={done}
            snoozed={snoozed}
            active={i === active}
            selected={selected.includes(n.id)}
            onActivate={() => setActiveIndex(i)}
            onToggleSelect={(id) => setChosen((prev) => toggleSelected(prev.filter((x) => idSet.has(x)), id))}
            rowRef={(el) => {
              if (el) rowRefs.current.set(n.id, el);
              else rowRefs.current.delete(n.id);
            }}
          />
        ))}
      </ul>
    </div>
  );
}
