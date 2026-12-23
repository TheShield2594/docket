"use client";

import type { Embed } from "@platform/team/text";
import { useEffect, useRef, useState } from "react";

type Choice = { id: string; name: string; views: { id: string; name: string }[] };

export async function chooseDatabases(): Promise<Choice[]> {
  const res = await fetch("/api/databases");
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as Choice[];
}

/** Chooses a database, and which of its views, to show in a note. */
export function PickDatabase({ onDone }: { onDone(embed: Embed | null): void }) {
  const [all, setAll] = useState<Choice[] | "failed">();
  const [id, setId] = useState("");
  const [view, setView] = useState("");
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    chooseDatabases().then(setAll, () => setAll("failed"));
  }, []);
  useEffect(() => first.current?.focus(), [all]);
  if (!all) return <p className="note">Loading databases…</p>;
  if (all === "failed") return <p className="form-error">Databases couldn&apos;t be loaded. Check your connection and try again.</p>;
  if (!all.length) return <p className="note">There are no databases in this workspace yet.</p>;
  const chosen = all.find((d) => d.id === id);
  return (
    <form
      className="quick"
      aria-label="Show a database"
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen) onDone({ label: chosen.name, id: chosen.id, query: view ? `view=${view}` : "" });
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone(null);
      }}
    >
      <select
        ref={first}
        required
        aria-label="Database"
        value={id}
        onChange={(e) => {
          setId(e.target.value);
          setView("");
        }}
      >
        <option value="">Choose a database</option>
        {all.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </select>
      <select aria-label="View" value={view} disabled={!chosen} onChange={(e) => setView(e.target.value)}>
        <option value="">All rows</option>
        {chosen?.views.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>
      <button>Show it here</button>
      <button type="button" className="quiet" onClick={() => onDone(null)}>
        Cancel
      </button>
      <span className="note">For filters that aren&apos;t saved, paste the address of the database&apos;s page on an empty line.</span>
    </form>
  );
}
