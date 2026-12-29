"use client";

import { ActionButton } from "@/components/forms";
import { showApps } from "../actions";

/** Chooses several apps at once. Boxes changed but not saved in the form go back to what's kept, which may be what it was already. */
export function Preset({ apps, form, children }: { /** Null for all of them. */ apps: string[] | null; form: string; children: string }) {
  return (
    <ActionButton
      action={async () => {
        const result = await showApps(apps);
        if (!result?.error) (document.getElementById(form) as HTMLFormElement | null)?.reset();
        return result;
      }}
    >
      {children}
    </ActionButton>
  );
}
