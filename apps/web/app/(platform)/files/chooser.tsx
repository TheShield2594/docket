"use client";

import type { FileTarget, SeveralFiles } from "@platform/team/server";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { TRASH_DAYS } from "@platform/team/model";
import { checkDownload, fileSeveral } from "./actions";
import { PlaceOptions } from "./places";

const things = (n: number) => (n === 1 ? "1 thing" : `${n} things`);
const target = (v: string): FileTarget => {
  const [kind, id] = v.split(":");
  return { kind: kind as FileTarget["kind"], id: id! };
};

/** A list with a box in front of each file and folder, and what can be done to the ones chosen. `places` is where they can go, or null for someone who can only look. */
export function Chooser({ items, places, children }: { items: string[]; places: { id: string; label: string }[] | null; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [said, setSaid] = useState<{ text?: string; failed?: SeveralFiles["failed"] }>({});
  const [pending, start] = useTransition();
  const boxes = () => [...(list.current?.querySelectorAll<HTMLInputElement>("input[name=item]") ?? [])];
  const count = () => setChosen(boxes().flatMap((b) => (b.checked ? [b.value] : [])));
  const all = (on: boolean) => {
    for (const b of boxes()) b.checked = on;
    count();
  };
  // Files come and go while some are chosen.
  useEffect(count, [items.join()]);

  const run = (act: () => Promise<{ text?: string; failed?: SeveralFiles["failed"] }>) =>
    start(async () => {
      try {
        setSaid(await act());
      } catch {
        setSaid({ text: "That didn't reach the server. Check your connection and try again." });
      }
    });
  const change = (to: string | null) =>
    run(async () => {
      const { error, result } = await fileSeveral(chosen.map(target), to);
      if (!result) return { text: error };
      // What it couldn't be done to stays chosen.
      const left = new Set(result.failed.map((f) => `${f.kind}:${f.id}`));
      for (const b of boxes()) if (chosen.includes(b.value) && !left.has(b.value)) b.checked = false;
      count();
      return { text: result.done ? `${things(result.done)} ${to === null ? "moved to the trash" : "moved"}.` : undefined, failed: result.failed };
    });
  const download = () =>
    run(async () => {
      const { error, files, failed } = await checkDownload(chosen.map(target));
      if (error) return { text: error };
      if (files) {
        const a = document.createElement("a");
        a.href = `/api/files/zip?${new URLSearchParams(chosen.map((c) => ["item", c]))}`;
        a.download = "";
        a.click();
      }
      return { text: files ? undefined : "There are no files in what you chose.", failed };
    });

  return (
    <div ref={list} onChange={(e) => (e.target as HTMLInputElement).name === "item" && count()}>
      <div className="several">
        <label className="several__all">
          <input
            type="checkbox"
            checked={chosen.length > 0 && chosen.length === items.length}
            ref={(el) => {
              if (el) el.indeterminate = chosen.length > 0 && chosen.length < items.length;
            }}
            onChange={(e) => all(e.target.checked)}
          />
          <span aria-live="polite">{chosen.length ? `${chosen.length} chosen` : "Choose all"}</span>
        </label>
        {chosen.length > 0 && (
          <div className="several__acts" role="group" aria-label="Do to the chosen files and folders">
            <button type="button" className="quiet" disabled={pending} onClick={download}>
              Download
            </button>
            {places && (
              <>
                <select aria-label="Move to" value="" disabled={pending} onChange={(e) => change(e.target.value)}>
                  <option value="" disabled>
                    Move to…
                  </option>
                  <PlaceOptions places={places.filter((x) => !chosen.includes(`folder:${x.id}`))} />
                </select>
                <button type="button" className="quiet danger" disabled={pending} onClick={() => window.confirm(`Delete ${things(chosen.length)}, with everything in folders among them? You can put them back from the trash for ${TRASH_DAYS} days.`) && change(null)}>
                  Delete
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <p className="note" role="status" hidden={!said.text}>
        {said.text}
      </p>
      {!!said.failed?.length && (
        <div className="form-error" role="alert">
          <p>{things(said.failed.length)} couldn&apos;t be done:</p>
          <ul>
            {said.failed.map((f) => (
              <li key={`${f.kind}:${f.id}`}>
                {f.name}: {f.error}
              </li>
            ))}
          </ul>
        </div>
      )}
      {children}
    </div>
  );
}
