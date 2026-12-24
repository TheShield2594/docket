"use client";

import { useState, useTransition } from "react";
import { ActionButton } from "@/components/forms";
import { addCalendar, otherCalendars } from "../actions";

/** The account's other calendars. Asked for only when wanted, as the provider has to be asked. */
export function OtherCalendars({ id }: { id: string }) {
  const [pending, start] = useTransition();
  const [found, setFound] = useState<Awaited<ReturnType<typeof otherCalendars>>>();
  const look = () =>
    start(async () => {
      const f = await otherCalendars(id).catch(() => ({ error: "Couldn't reach the server. Check your connection and try again." }));
      setFound(f);
    });
  return (
    <div className="others" aria-live="polite">
      <button type="button" className="quiet" disabled={pending} onClick={look}>
        {pending ? "Looking…" : "Add another calendar from this account"}
      </button>
      {found && "error" in found && <p className="form-error">{found.error}</p>}
      {found && "list" in found && !found.list.length && <p className="note">They&apos;re all here already.</p>}
      {found && "list" in found && (
        <ul className="plain">
          {found.list.map((c) => (
            <li key={c.id} className="inline">
              {c.title}
              <ActionButton
                action={async () => {
                  const r = await addCalendar(id, c.id);
                  if (!r.error) setFound((f) => (f && "list" in f ? { list: f.list.filter((x) => x.id !== c.id) } : f));
                  return r;
                }}
                className="quiet"
                aria-label={`Add ${c.title}`}
              >
                Add
              </ActionButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
