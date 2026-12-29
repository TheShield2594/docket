"use client";

import { useClock } from "@/components/clock";
import type { ChannelGuest } from "@platform/team/server";
import { useState, useTransition, type FormEvent } from "react";
import { ActionButton } from "@/components/forms";
import { brief } from "@/lib/dates";
import { inviteGuest, newGuestLink, removeGuest, type GuestLink } from "./actions";

/** People from outside in this channel, and letting one in. */
export function Guests({ channelId, title, guests, canEdit, tz }: { channelId: string; title: string; guests: ChannelGuest[]; canEdit: boolean; tz: string }) {
  const clock = useClock();
  const [link, setLink] = useState<{ name: string; url: string }>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const ask = (name: string, get: () => Promise<GuestLink>, done?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await get().catch((): GuestLink => ({ error: "Couldn't reach the server. Check your connection and try again." }));
      if ("error" in r) return setError(r.error);
      setLink({ name, url: `${location.origin}${r.path}` });
      done?.();
    });
  const invite = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    ask(String(data.get("name")).trim(), () => inviteGuest(channelId, data), () => form.reset());
  };
  if (!guests.length && !canEdit) return null;
  return (
    <section aria-labelledby="guests-h" className="guests">
      <h2 id="guests-h">Guests from outside</h2>
      {guests.length > 0 && (
        <ul>
          {guests.map((g) => (
            <li key={g.id}>
              {g.name}
              <span className="note">
                {" "}
                {g.joined ? "" : "hasn't opened the link, "}until {brief(g.expiresAt, tz, clock)}, invited by {g.invitedBy}
              </span>
              {canEdit && (
                <span className="guests__tools">
                  <button type="button" className="linky" disabled={pending} onClick={() => window.confirm(`Make a new link for ${g.name}? The one they have stops working.`) && ask(g.name, () => newGuestLink(g.id))}>
                    New link
                  </button>
                  <ActionButton action={removeGuest.bind(null, g.id)} className="linky" confirm={`Remove ${g.name}? They can't read ${title} any more. What they said stays.`}>
                    Remove
                  </ActionButton>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {link && (
        <p role="status" className="guests__link">
          Send this link to {link.name}. It works once, and isn&apos;t shown again.
          <input readOnly value={link.url} aria-label={`Link for ${link.name}`} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" onClick={() => void navigator.clipboard?.writeText(link.url)}>
            Copy
          </button>
        </p>
      )}
      {canEdit && (
        <form method="post" onSubmit={invite} className="fields" aria-busy={pending}>
          <label>
            Their name
            <input name="name" required maxLength={60} autoComplete="off" />
          </label>
          <label>
            For how long
            <select name="days" defaultValue="30">
              <option value="7">A week</option>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
            </select>
          </label>
          <label className="check">
            <input type="checkbox" name="all" /> They can read what&apos;s been said already
          </label>
          <button>Invite a guest</button>
          <p className="note">They can read and write in {title}, and nothing else here.</p>
        </form>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
