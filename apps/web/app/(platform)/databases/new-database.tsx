"use client";

import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { createDatabase } from "./actions";
import { ImportCsv } from "./import";

/** Starts a database, empty or from a file. */
export function NewDatabase() {
  const [isPrivate, setPrivate] = useState(false);
  return (
    <div className="quick">
      <ActionForm action={createDatabase} className="quick">
        <input name="name" required maxLength={80} placeholder="New database, such as Suppliers" aria-label="Name of the new database" autoComplete="off" />
        <label className="check">
          <input type="checkbox" name="private" checked={isPrivate} onChange={(e) => setPrivate(e.target.checked)} />
          Private
        </label>
        <button>Create</button>
      </ActionForm>
      <ImportCsv isPrivate={isPrivate} />
      <span className="note" role="status">
        {isPrivate && "Only you will see it, until you share it."}
      </span>
    </div>
  );
}
