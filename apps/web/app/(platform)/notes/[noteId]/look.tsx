"use client";

import { NOTE_TONES } from "@platform/team/note-look";
import { useState } from "react";
import { reach } from "@/components/forms";
import { PickFiles } from "@/components/upload";
import { sendFile, uploadUrl } from "@/lib/send-file";
import { setLook } from "../actions";

const ICONS = ["📌", "📋", "📅", "💡", "🎯", "🚀", "🏠", "🌿", "🧾", "💬", "🔧", "📦", "🎓", "🍽️", "✈️", "❤️", "⭐", "⚠️"];
const TONE: Record<(typeof NOTE_TONES)[number], string> = { stone: "Stone", moss: "Moss", sea: "Sea", dusk: "Dusk", clay: "Clay", straw: "Straw" };

/** Chooses a note's icon and cover. */
export function Look({ id, icon, cover }: { id: string; icon: string | null; cover: string | null }) {
  const [error, setError] = useState<string>();
  const [own, setOwn] = useState("");
  const set = async (look: { icon?: string | null; cover?: string | null }) => {
    const e = (await reach(() => setLook(id, look)))?.error;
    setError(e);
    return !e;
  };
  return (
    <details className="pop look">
      <summary>{icon || cover ? "Change icon or cover" : "Add icon or cover"}</summary>
      <div className="look__panel">
        <h2>Icon</h2>
        <div className="look__icons">
          {ICONS.map((x) => (
            <button key={x} type="button" aria-pressed={x === icon} aria-label={`Icon ${x}`} onClick={() => void set({ icon: x })}>
              {x}
            </button>
          ))}
        </div>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            void set({ icon: own }).then((ok) => ok && setOwn(""));
          }}
        >
          <input value={own} onChange={(e) => setOwn(e.target.value)} aria-label="Another emoji" placeholder="Another emoji" size={14} maxLength={40} autoComplete="off" required />
          <button>Use</button>
          {icon && (
            <button type="button" className="quiet" onClick={() => void set({ icon: null })}>
              Remove icon
            </button>
          )}
        </form>
        <h2>Cover</h2>
        <div className="look__tones">
          {NOTE_TONES.map((t) => (
            <button key={t} type="button" className={`cover--${t}`} aria-pressed={cover === `tone:${t}`} aria-label={TONE[t]} title={TONE[t]} onClick={() => void set({ cover: `tone:${t}` })} />
          ))}
        </div>
        <div className="inline">
          <PickFiles
            accept="image/png,image/jpeg,image/gif,image/webp"
            onFile={async (f) => {
              const file = await sendFile(uploadUrl(f.name, { note: id }), f);
              const e = (await reach(() => setLook(id, { cover: `file:${file.id}` })))?.error;
              if (e) throw new Error(e);
              return file.overLimit ? "Added. The workspace is now over its storage allowance." : undefined;
            }}
          >
            Use a picture
          </PickFiles>
          {cover && (
            <button type="button" className="quiet" onClick={() => void set({ cover: null })}>
              Remove cover
            </button>
          )}
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
