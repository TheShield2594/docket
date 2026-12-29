"use client";

import { useState } from "react";
import { ActionButton, ActionForm } from "@/components/forms";
import { Copy } from "../account";
import { addPerson, resetPassword, type NewPassword } from "../actions";

/** A password that's been made for someone. It's only ever here, until the page is left. */
function Once({ made, onDone }: { made: NewPassword; onDone: () => void }) {
  return (
    <div className="once" role="status">
      <p>
        <strong>Give {made.name} this password.</strong> It isn&apos;t shown again. They can change it in their settings.
      </p>
      <p className="secret">{made.password}</p>
      <p className="inline">
        <Copy text={`${location.origin}/sign-in\nEmail: ${made.email}\nPassword: ${made.password}`}>Copy how to sign in</Copy>
        <button type="button" className="quiet" onClick={onDone}>
          Done
        </button>
      </p>
    </div>
  );
}

export function RoleOptions() {
  return (
    <>
      <option value="editor">Editor</option>
      <option value="viewer">Viewer</option>
      <option value="admin">Admin</option>
    </>
  );
}

export function AddPerson() {
  const [made, setMade] = useState<NewPassword>();
  return (
    <>
      {made && <Once made={made} onDone={() => setMade(undefined)} />}
      {/* Emptied only once it has worked. */}
      <ActionForm
        key={made?.email}
        className="fields"
        action={async (data) => {
          const done = await addPerson(data);
          if (done.error !== undefined) return { error: done.error };
          setMade(done);
        }}
      >
        <label>
          Name
          <input name="name" required maxLength={100} autoComplete="off" />
        </label>
        <label>
          Email
          <input name="email" type="email" required maxLength={254} autoComplete="off" />
        </label>
        <label>
          Role
          <select name="role" defaultValue="editor">
            <RoleOptions />
          </select>
        </label>
        <button className="button--primary">Add</button>
      </ActionForm>
    </>
  );
}

export function ResetPassword({ id, name }: { id: string; name: string }) {
  const [made, setMade] = useState<NewPassword>();
  if (made) return <Once made={made} onDone={() => setMade(undefined)} />;
  return (
    <ActionButton
      confirm={`Make a new password for ${name}? The one they have stops working, and they're signed out everywhere.`}
      action={async () => {
        const done = await resetPassword(id);
        if (done.error !== undefined) return { error: done.error };
        setMade(done);
      }}
    >
      Make a new password
    </ActionButton>
  );
}
