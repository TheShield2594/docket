"use client";

import { useEffect, useRef, useState } from "react";
import { ActionForm } from "@/components/forms";
import { moveNote, placesFor } from "../actions";

/** Chooses which note this one is kept inside. The choices are only looked up when they're wanted. */
export function MoveNote({ id, parentId }: { id: string; parentId: string | null }) {
  const [places, setPlaces] = useState<{ id: string; label: string }[] | "loading" | "failed">();
  const first = useRef<HTMLSelectElement>(null);
  const ready = Array.isArray(places);
  useEffect(() => {
    if (ready) first.current?.focus();
  }, [ready]);
  if (!places || places === "failed")
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setPlaces("loading");
            placesFor(id).then(setPlaces, () => setPlaces("failed"));
          }}
        >
          Move
        </button>
        {places === "failed" && (
          <span className="form-error" role="alert">
            Notes couldn&apos;t be loaded. Check your connection and try again.
          </span>
        )}
      </>
    );
  if (places === "loading") return <p className="note">Loading notes…</p>;
  return (
    <ActionForm action={moveNote.bind(null, id)} className="fields" aria-label="Move this note" onDone={() => setPlaces(undefined)}>
      <label>
        Inside
        <select name="parent" ref={first} defaultValue={places.some((p) => p.id === parentId) ? parentId! : ""}>
          <option value="">Nothing: at the top</option>
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <div className="inline">
        <button>Move</button>
        <button type="button" className="quiet" onClick={() => setPlaces(undefined)}>
          Cancel
        </button>
      </div>
    </ActionForm>
  );
}
