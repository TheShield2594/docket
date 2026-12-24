"use client";

import { BOOKING_LIMITS, BOOKING_MODES, type BookingMode } from "@platform/team/booking";
import type { BookingPageView } from "@platform/team/server";
import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { savePage } from "./actions";

/** Makes a booking page, or changes one. */
export function PageForm({ page, me, people, boxes, tz }: { page?: BookingPageView; me: string; /** Those who have set their hours, or are on the page already. */ people: { id: string; name: string }[]; boxes: { id: string; address: string }[]; tz: string }) {
  const [mode, setMode] = useState<BookingMode>(page?.mode ?? "one");
  return (
    <ActionForm action={savePage.bind(null, page?.id ?? null)} className="fields">
      <input type="hidden" name="tz" value={page?.tz ?? tz} />
      <div className="fields__row">
        <label>
          Title
          <input name="title" required maxLength={120} defaultValue={page?.title} placeholder="Introductory call" autoComplete="off" />
        </label>
        <label>
          Address: /book/…
          <input name="slug" required minLength={3} maxLength={60} defaultValue={page?.slug} placeholder="intro-call" autoComplete="off" autoCapitalize="none" spellCheck={false} />
        </label>
      </div>
      <label>
        Introduction
        <textarea name="intro" rows={2} maxLength={BOOKING_LIMITS.intro} defaultValue={page?.intro} />
      </label>
      <label>
        Where
        <input name="location" maxLength={200} defaultValue={page?.location} placeholder="A room, or a link to a call" autoComplete="off" />
      </label>
      <div className="fields__row">
        <label>
          Lengths, in minutes
          <input name="durations" required defaultValue={page?.durations.join(", ") ?? "30"} placeholder="15, 30, 60" autoComplete="off" />
        </label>
        <label>
          Days ahead
          <input name="daysAhead" type="number" min={1} max={BOOKING_LIMITS.daysAhead} required defaultValue={page?.daysAhead ?? 60} />
        </label>
        <label>
          Send invitations from
          <select name="mailbox" required defaultValue={page?.mailboxId ?? boxes[0]?.id}>
            {boxes.map((b) => (
              <option key={b.id} value={b.id}>
                {b.address}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset>
        <legend>Who the booking is with</legend>
        {(Object.keys(BOOKING_MODES) as BookingMode[]).map((m) => (
          <label key={m} className="check">
            <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} />
            {BOOKING_MODES[m]}
          </label>
        ))}
      </fieldset>
      {mode !== "one" && (
        <fieldset>
          <legend>People. Only those who have set their hours can be chosen.</legend>
          {people.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" name="host" value={p.id} defaultChecked={page ? page.hosts.includes(p.id) : p.id === me} />
              {p.name}
            </label>
          ))}
        </fieldset>
      )}
      <button>{page ? "Save" : "Make the page"}</button>
    </ActionForm>
  );
}
