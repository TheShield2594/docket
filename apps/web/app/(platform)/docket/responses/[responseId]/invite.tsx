"use client";

import { useState } from "react";
import { CopyText } from "../../forms/[formId]/copy-text";
import { invite, type Invited } from "../actions";

/** A new link for whoever's turn it is, to copy or to email. It's shown once. */
export function Invite({ id, label, canEmail }: { id: string; label: string; canEmail: boolean }) {
  const [made, setMade] = useState<Invited | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMade(await invite(id, String(new FormData(e.currentTarget).get("email") ?? "")).catch((): Invited => ({ ok: false, message: "Couldn't reach the server. Check your connection and try again." })));
        setBusy(false);
      }}
    >
      {canEmail && (
        <p>
          <label htmlFor="invite-email">Email it to (optional)</label>
          <input id="invite-email" name="email" type="email" autoComplete="off" />
        </p>
      )}
      <button type="submit" disabled={busy}>
        {busy ? "Making…" : `New link for ${label}`}
      </button>
      <p className="note">The link they had before stops working. Anything they saved stays.</p>
      <div role="status">
        {made && <p className={made.ok && !made.warning ? "note" : "error"}>{made.ok ? (made.warning ?? (made.sent ? `Sent to ${made.sent}.` : "Copy it now: it isn't shown again.")) : made.message}</p>}
        {made?.ok && <CopyText label={`Link for ${label}`} text={made.url} button="Copy link" rows={3} />}
      </div>
    </form>
  );
}
