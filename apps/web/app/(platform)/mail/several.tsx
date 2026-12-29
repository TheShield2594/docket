"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import type { MailLabel, MailView } from "@platform/team/server";
import { SNOOZES } from "@platform/team/snooze";
import { reach } from "@/components/forms";
import { offerUndo } from "@/components/undo";
import { fileSeveral, markAllRead, undoMail, type MailUndo } from "./actions";

const DID: Record<string, string> = { archive: "archived", inbox: "moved to the inbox", trash: "deleted", restore: "restored", flag: "flagged", unflag: "no longer flagged", read: "marked read", unread: "marked unread", snooze: "snoozed" };
const conversations = (n: number) => (n === 1 ? "1 conversation" : `${n} conversations`);

/** A list of conversations with a box in front of each, and what can be done to the ones chosen. */
export function Several({ view, labels, ids, query, unread, find, children }: { view: MailView; labels: MailLabel[]; ids: string[]; query: Parameters<typeof markAllRead>[0]; unread: boolean; find: ReactNode; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const boxes = () => [...(list.current?.querySelectorAll<HTMLInputElement>("input[name=thread]") ?? [])];
  const count = () => setChosen(boxes().flatMap((b) => (b.checked ? [b.value] : [])));
  const all = (on: boolean) => {
    for (const b of boxes()) b.checked = on;
    count();
  };
  const shown = ids.join();
  // Conversations come and go while some are chosen.
  useEffect(count, [shown]);

  const run = (what: string) =>
    start(async () => {
      const sent = new Set(chosen);
      let result: { error?: string; left?: string[]; undo?: MailUndo };
      try {
        result = await fileSeveral(chosen, what);
      } catch {
        result = { error: "That didn't reach the server. Check your connection and try again." };
      }
      setError(result.error);
      if (result.error && !result.left) return;
      const { undo } = result;
      const verb = DID[what === "snooze:now" ? "inbox" : what.split(":")[0]!];
      if (verb && undo && "states" in undo && undo.states.length) offerUndo({ text: `${conversations(undo.states.length)} ${verb}`, undo: () => undoMail(undo) });
      // What was chosen meanwhile stays chosen, and so does what it couldn't be done to.
      for (const b of boxes()) if (sent.has(b.value) && !result.left?.includes(b.value)) b.checked = false;
      count();
    });
  const markAll = () =>
    start(async () => {
      const result: { error?: string; undo?: MailUndo } = (await reach(() => markAllRead(query))) ?? {};
      setError(result.error);
      const { undo } = result;
      if (undo && "unread" in undo && undo.unread.length) offerUndo({ text: `${conversations(undo.unread.length)} marked read`, undo: () => undoMail(undo) });
    });
  const button = (what: string, label: string) => (
    <button type="button" className="quiet" disabled={pending} onClick={() => run(what)}>
      {label}
    </button>
  );
  const groups = [labels.filter((l) => !l.shared), labels.filter((l) => l.shared)] as const;
  const options = (verb: string, prefix: string) =>
    groups.flatMap((g, i) =>
      g.map((l) => (
        <option key={`${verb}${l.id}`} value={`${verb}:${l.id}`}>
          {prefix} {l.name}
          {i === 1 ? " (shared)" : ""}
        </option>
      )),
    );

  return (
    <div ref={list} onChange={(e) => (e.target as HTMLInputElement).name === "thread" && count()}>
      <div className="several">
        <label className="several__all">
          <input
            type="checkbox"
            checked={chosen.length > 0 && chosen.length === ids.length}
            ref={(el) => {
              if (el) el.indeterminate = chosen.length > 0 && chosen.length < ids.length;
            }}
            onChange={(e) => all(e.target.checked)}
          />
          <span aria-live="polite">{chosen.length ? `${chosen.length} chosen` : "Choose all"}</span>
        </label>
        {chosen.length > 0 && (
          <div className="several__acts" role="group" aria-label="Do to the chosen conversations">
            {view === "trash" ? (
              button("restore", "Restore")
            ) : (
              <>
                {view === "archive" ? button("inbox", "To inbox") : button("archive", "Archive")}
                {button("trash", "Delete")}
                {button("read", "Mark read")}
                {button("unread", "Mark unread")}
                {view === "flagged" ? button("unflag", "Remove flag") : button("flag", "Flag")}
                <select aria-label="Snooze" value="" disabled={pending} onChange={(e) => run(e.target.value)}>
                  <option value="" disabled>
                    Snooze…
                  </option>
                  {SNOOZES.map((s) => (
                    <option key={s.id} value={`snooze:${s.id}`}>
                      {s.label}
                    </option>
                  ))}
                  {view === "snoozed" && <option value="snooze:now">Back to the inbox now</option>}
                </select>
              </>
            )}
            {labels.length > 0 && (
              <select aria-label="Labels" value="" disabled={pending} onChange={(e) => run(e.target.value)}>
                <option value="" disabled>
                  Label…
                </option>
                {options("label", "Add")}
                {options("unlabel", "Take off")}
              </select>
            )}
          </div>
        )}
        {chosen.length === 0 && unread && (
          <button type="button" className="quiet" disabled={pending} onClick={markAll}>
            Mark all read
          </button>
        )}
        {/* Hidden rather than gone, so that what's been typed in it stays. */}
        <div className="push" hidden={chosen.length > 0}>
          {find}
        </div>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {children}
    </div>
  );
}
