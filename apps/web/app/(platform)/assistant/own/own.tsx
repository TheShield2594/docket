"use client";

import type { OwnSettings } from "@platform/team/server";
import { useState } from "react";
import { ActionButton, ActionForm } from "@/components/forms";
import { forgetOwn, saveOwn } from "../actions";
import { ProviderFields } from "../provider-fields";

export function Own({ own }: { own: OwnSettings }) {
  const [provider, setProvider] = useState(own.provider ?? own.choices[0]!);
  return (
    <>
      <ActionForm action={saveOwn} className="fields">
        <ProviderFields options={own.choices} value={provider} onChange={setProvider} saved={own} />
        <button className="button--primary">Save</button>
      </ActionForm>
      {own.hasKey && (
        <p>
          <ActionButton action={forgetOwn} className="quiet danger" confirm="Forget your key? You can't ask the assistant anything until you add one again.">
            Forget my key
          </ActionButton>
        </p>
      )}
    </>
  );
}
