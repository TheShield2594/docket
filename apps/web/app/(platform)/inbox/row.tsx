"use client";

import { kindLabel } from "@platform/team/model";
import { HAPPENED } from "@platform/team/notices";
import type { InboxItem } from "@platform/team/server";
import { ActionButton, reach } from "@/components/forms";
import Link from "@/components/link";
import { brief, fullDate } from "@/lib/dates";
import { INBOX_SNOOZE_PRESETS, type InboxSnoozePreset } from "@/lib/inbox-triage";
import { useState, useTransition } from "react";
import { setDone, setRead, snoozeInbox, unsnoozeInbox } from "./actions";

/** Something waiting for a person, or with `done`, something they've dealt with. */
export function InboxRow({
  n,
  tz,
  done = false,
  snoozed = false,
  active = false,
  selected = false,
  onToggleSelect,
  onActivate,
  rowRef,
}: {
  n: InboxItem;
  tz: string;
  done?: boolean;
  snoozed?: boolean;
  active?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  onActivate?: () => void;
  rowRef?: (el: HTMLLIElement | null) => void;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const isSnoozed = Boolean(n.snoozedUntilAt && n.snoozedUntilAt.getTime() > Date.now());
  const run = (action: () => Promise<{ error?: string } | void>) =>
    start(async () => {
      setError(undefined);
      const result = await reach(action);
      setError(result?.error);
    });
  const className = ["row", n.readAt ? "" : "row--unread", active ? "is-active" : "", selected ? "is-selected" : ""].filter(Boolean).join(" ");

  return (
    <li ref={rowRef} data-row data-active={active ? "true" : undefined} className={className} onMouseDown={onActivate}>
      <label className="row__pick">
        <input type="checkbox" checked={selected} onChange={() => onToggleSelect?.(n.id)} aria-label={`Choose: ${n.about.title}`} />
      </label>
      <span className={n.readAt ? "dot" : "dot dot--new"}>{!n.readAt && <span className="sr-only">Unread</span>}</span>
      <Link href={n.about.href} className="row__main" onClick={onActivate}>
        <span className="row__line">
          {n.actorName ? `${n.actorName} ` : ""}
          {HAPPENED[n.type]} {n.type !== "dm" && <strong>{n.about.title}</strong>}
        </span>
        {n.excerpt && n.excerpt !== n.about.title && <span className="row__sub">{n.excerpt}</span>}
      </Link>
      {isSnoozed && n.snoozedUntilAt && (
        <span className="kind" title={`Snoozed until ${fullDate(n.snoozedUntilAt, tz)}`}>
          until {brief(n.snoozedUntilAt, tz)}
        </span>
      )}
      <span className="kind">{kindLabel(n.about.kind)}</span>
      <time dateTime={n.createdAt.toISOString()} title={fullDate(n.createdAt, tz)}>
        {brief(n.createdAt, tz)}
      </time>
      <select
        className="quiet"
        aria-label={`Snooze: ${n.about.title}`}
        value=""
        disabled={pending}
        onChange={(e) => {
          const value = e.target.value;
          e.currentTarget.value = "";
          if (!value) return;
          if (value === "now") run(() => unsnoozeInbox([n.id]));
          else run(() => snoozeInbox([n.id], value as InboxSnoozePreset));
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
      <ActionButton action={setRead.bind(null, [n.id], !n.readAt)} className="quiet" aria-label={`${n.readAt ? "Mark unread" : "Mark read"}: ${n.about.title}`}>
        {n.readAt ? "Mark unread" : "Mark read"}
      </ActionButton>
      <ActionButton action={setDone.bind(null, [n.id], !done)} className="quiet" aria-label={`${done ? "Move back" : "Done"}: ${n.about.title}`}>
        {done ? "Move back" : "Done"}
      </ActionButton>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </li>
  );
}
