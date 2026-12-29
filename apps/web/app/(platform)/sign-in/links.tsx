"use client";

import { useState } from "react";
import { ActionButton, ActionForm } from "@/components/forms";
import { choosePassword, confirmEmail, forgot } from "./actions";

export function Forgot() {
  const [sent, setSent] = useState(false);
  if (sent) return <p role="status">If someone here has that address, a link is on its way to it. It works for an hour. Nothing after a few minutes? Look in your spam folder, or ask an admin.</p>;
  return (
    <ActionForm action={forgot} className="fields sign-in" onDone={() => setSent(true)}>
      <label>
        Email
        <input name="email" type="email" required maxLength={254} autoComplete="username" autoFocus />
      </label>
      <button className="button--primary">Send me a link</button>
    </ActionForm>
  );
}

export function ChoosePassword({ token, email, min }: { token: string; email: string; min: number }) {
  return (
    <ActionForm action={choosePassword.bind(null, token)} className="fields sign-in">
      {/* So password managers know whose it is. */}
      <input type="email" name="email" defaultValue={email} autoComplete="username" hidden readOnly />
      <label>
        New password, at least {min} characters
        <input name="next" type="password" required minLength={min} autoComplete="new-password" autoFocus />
      </label>
      <label>
        New password again
        <input name="again" type="password" required minLength={min} autoComplete="new-password" />
      </label>
      <button className="button--primary">Save and sign in</button>
    </ActionForm>
  );
}

/** A button, because programs that check mail for bad links open them. */
export function ConfirmEmail({ token, to }: { token: string; to: string }) {
  const [done, setDone] = useState(false);
  if (done)
    return (
      <p role="status">
        Done. You now sign in with {to}. <a href="/today">Go to Docket</a>
      </p>
    );
  return (
    <ActionButton
      className="button--primary"
      action={async () => {
        const result = await confirmEmail(token);
        if (result?.error) return result;
        setDone(true);
      }}
    >
      Use this address
    </ActionButton>
  );
}
