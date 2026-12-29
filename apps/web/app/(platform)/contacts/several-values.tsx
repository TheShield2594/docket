"use client";

import { useState } from "react";
import { CRM_LIMITS } from "@platform/team/crm";

/** One input for each of several values, all with the same name, the main one first. */
export function Several({ name, type, label, more, values, maxLength }: { name: string; type: "email" | "tel" | "text"; label: string; more: string; values: string[]; maxLength: number }) {
  const [extra, setExtra] = useState(0);
  const count = Math.max(1, values.length) + extra;
  return (
    <fieldset className="several-values">
      <legend>{label}</legend>
      {Array.from({ length: count }, (_, i) => (
        <input key={i} name={name} type={type} maxLength={maxLength} defaultValue={values[i] ?? ""} aria-label={i ? `${label} ${i + 1}` : label} autoComplete="off" autoFocus={i > 0 && i >= values.length && i === count - 1} />
      ))}
      {count < CRM_LIMITS.methods && (
        <button type="button" className="linky" onClick={() => setExtra(extra + 1)}>
          {more}
        </button>
      )}
    </fieldset>
  );
}
