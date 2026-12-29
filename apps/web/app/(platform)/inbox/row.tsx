"use client";

import { useClock } from "@/components/clock";
import { kindLabel } from "@platform/team/model";
import { HAPPENED } from "@platform/team/notices";
import type { InboxItem } from "@platform/team/server";
import { ActionButton, reach } from "@/components/forms";
import Link from "@/components/link";
import { brief, fullDate } from "@/lib/dates";
import { INBOX_ACT_LABEL, INBOX_SNOOZE_PRESETS, inboxActs, type InboxSnoozePreset } from "@/lib/inbox-triage";
import { useState, useTransition } from "react";
import { actOnInbox, setDone, setRead, snoozeInbox, unsnoozeInbox } from "./actions";
import { undoable } from "./undoable";

/** Something waiting for a person, or with `done`, something they've dealt with. */
export function InboxRow({
  n,
  tz,
  done = false,
  snoozed = false,
  active = false,
  selected = false,
  canEdit = false,
  onToggleSelect,
  onActivate,
  onPreview,
  rowRef,
}: {
  n: InboxItem;
  tz: string;
  done?: boolean;
  snoozed?: boolean;
  active?: boolean;
  selected?: boolean;
  /** Whether this person can change tasks and mail, and so finish or file them from here. */
  canEdit?: boolean;
  onToggleSelect?: (id: string) => void;
  onActivate?: () => void;
  /** Shows it beside the list instead of opening it. False when there's no room for that. */
  onPreview?: () => boolean;
  rowRef?: (el: HTMLLIElement | null) => void;
}) {
  const clock = useClock();
  const isSnoozed = Boolean(n.snoozedUntilAt && n.snoozedUntilAt.getTime() > Date.now());
  const act = inboxActs(n, canEdit).find((a) => a !== "reply");
  const className = ["row", n.readAt ? "" : "row--unread", active ? "is-active" : "", selected ? "is-selected" : ""].filter(Boolean).join(" ");

  return (
    <li ref={rowRef} data-row data-active={active ? "true" : undefined} className={className} onMouseDown={onActivate}>
      <label className="row__pick">
        <input type="checkbox" checked={selected} onChange={() => onToggleSelect?.(n.id)} aria-label={`Choose: ${n.about.title}`} />
      </label>
      <span className={n.readAt ? "dot" : "dot dot--new"}>{!n.readAt && <span className="sr-only">Unread</span>}</span>
      <Link href={n.about.href} className="row__main"
        onFocus={onActivate}
        onClick={(e) => {
          // A plain click looks; the keyboard, a second click, or a click for a new tab opens.
          if (e.detail === 1 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && onPreview?.()) e.preventDefault();
        }}
      >
        <span className="row__line">
          {n.actorName ? `${n.actorName} ` : ""}
          {HAPPENED[n.type]} {n.type !== "dm" && <strong>{n.about.title}</strong>}
        </span>
        {n.excerpt && n.excerpt !== n.about.title && <span className="row__sub">{n.excerpt}</span>}
      </Link>
      {isSnoozed && n.snoozedUntilAt && (
        <span className="kind" title={`Snoozed until ${fullDate(n.snoozedUntilAt, tz, clock)}`}>
          until {brief(n.snoozedUntilAt, tz, clock)}
        </span>
      )}
      <span className="kind">{kindLabel(n.about.kind)}</span>
      <time dateTime={n.createdAt.toISOString()} title={fullDate(n.createdAt, tz, clock)}>
        {brief(n.createdAt, tz, clock)}
      </time>
      {n.type === "reminder" && n.about.join && !done && (
        <a href={n.about.join} target="_blank" rel="noopener" className="button" aria-label={`Join: ${n.about.title} (opens in a new tab)`}>
          Join
        </a>
      )}
      {act && !done && (
        <ActionButton action={undoable(act === "complete" ? "Task finished" : "Mail archived", () => actOnInbox(n.id, act))} className="quiet" aria-label={`${INBOX_ACT_LABEL[act]}: ${n.about.title}`}>
          {INBOX_ACT_LABEL[act]}
        </ActionButton>
      )}
      <SnoozeChoice n={n} snoozed={snoozed} />
      <ActionButton action={undoable(n.readAt ? "Marked unread" : "Marked read", () => setRead([n.id], !n.readAt))} className="quiet row__read" aria-label={`${n.readAt ? "Mark unread" : "Mark read"}: ${n.about.title}`}>
        {n.readAt ? "Mark unread" : "Mark read"}
      </ActionButton>
      <ActionButton action={undoable(done ? "Moved back" : "Marked done", () => setDone([n.id], !done))} className="quiet" aria-label={`${done ? "Move back" : "Done"}: ${n.about.title}`}>
        {done ? "Move back" : "Done"}
      </ActionButton>
    </li>
  );
}

export function SnoozeChoice({ n, snoozed = false }: { n: InboxItem; snoozed?: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const isSnoozed = Boolean(n.snoozedUntilAt && n.snoozedUntilAt.getTime() > Date.now());
  const run = (action: () => Promise<{ error?: string } | void>) => start(async () => setError((await reach(action))?.error));
  return (
    <>
      <select
        className="quiet"
        aria-label={`Snooze: ${n.about.title}`}
        value=""
        disabled={pending}
        onChange={(e) => {
          const value = e.target.value;
          e.currentTarget.value = "";
          if (!value) return;
          if (value === "now") run(undoable("Back in the inbox", () => unsnoozeInbox([n.id])));
          else run(undoable("Snoozed", () => snoozeInbox([n.id], value as InboxSnoozePreset)));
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
        {(isSnoozed || snoozed) && <option value="now">Unsnooze</option>}
      </select>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
