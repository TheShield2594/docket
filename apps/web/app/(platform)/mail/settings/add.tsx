"use client";

import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { addMailbox } from "../actions";

export function AddMailbox({ isAdmin, providers }: { isAdmin: boolean; providers: { id: string; name: string }[] }) {
  const [kind, setKind] = useState(providers[0]?.id ?? "imap");
  const provider = providers.find((p) => p.id === kind);
  return (
    <ActionForm action={addMailbox} className="fields">
      <fieldset>
        <legend>Kind of mailbox</legend>
        {providers.map((p) => (
          <label key={p.id} className="check">
            <input type="radio" name="kind" value={p.id} checked={kind === p.id} onChange={() => setKind(p.id)} /> A {p.name} account: sign in there, with no password kept here
          </label>
        ))}
        <label className="check">
          <input type="radio" name="kind" value="imap" checked={kind === "imap"} onChange={() => setKind("imap")} /> {providers.length ? "Any other account" : "An account I already have"} (IMAP and SMTP)
        </label>
        <label className="check">
          <input type="radio" name="kind" value="local" checked={kind === "local"} onChange={() => setKind("local")} /> Internal: only reaches other mailboxes on this platform
        </label>
      </fieldset>
      <div className="fields__row">
        <label>
          Name
          <input name="name" required maxLength={80} placeholder="Front desk" autoComplete="off" />
        </label>
        {!provider && (
          <label>
            Email address
            <input name="address" type="email" required maxLength={254} autoComplete="off" />
          </label>
        )}
      </div>
      {isAdmin && (
        <label className="check">
          <input type="checkbox" name="shared" /> Shared: everyone in the workspace can read it
        </label>
      )}
      {kind === "imap" && (
        <>
          <div className="fields__row">
            <label>
              User name
              <input name="user" required autoComplete="off" />
            </label>
            <label>
              Password
              <input name="password" type="password" required autoComplete="new-password" />
            </label>
          </div>
          <p className="note">Many providers need an app password here instead of your usual one. It&apos;s stored encrypted and never shown again.</p>
          <div className="fields__row">
            <label>
              Incoming server (IMAP)
              <input name="imapHost" required placeholder="imap.example.org" autoComplete="off" spellCheck={false} />
            </label>
            <label>
              Port
              <select name="imapPort" defaultValue="993">
                <option value="993">993 (TLS)</option>
                <option value="143">143 (STARTTLS)</option>
              </select>
            </label>
            <label>
              Outgoing server (SMTP)
              <input name="smtpHost" required placeholder="smtp.example.org" autoComplete="off" spellCheck={false} />
            </label>
            <label>
              Port
              <select name="smtpPort" defaultValue="465">
                <option value="465">465 (TLS)</option>
                <option value="587">587 (STARTTLS)</option>
                <option value="2525">2525 (STARTTLS)</option>
                <option value="25">25 (STARTTLS)</option>
              </select>
            </label>
          </div>
        </>
      )}
      <button className="button--primary">{provider ? `Continue to ${provider.name}` : kind === "imap" ? "Check and connect" : "Create"}</button>
    </ActionForm>
  );
}
