"use client";

import { LIMITS } from "@platform/team/model";
import { useEffect, useRef, useState } from "react";
import { bytes } from "@/lib/bytes";
import { sendFileSlowly } from "@/lib/send-file";

interface Item {
  key: number;
  name: string;
  size: number;
  /** Once it's uploaded. */
  id?: string;
  /** From 0 to 1. */
  done: number;
  stop: AbortController;
}

export const takeBack = (id: string) => void fetch(`/api/mail/attachments/${id}`, { method: "DELETE", keepalive: true }).catch(() => {});

/** A file that's uploaded already. */
export interface Attached {
  id: string;
  name: string;
  size: number;
}

/**
 * Files to send with the mail this is in the form of. They upload as soon as they're chosen or
 * dropped anywhere on the form. `onChange` hears when one is ready or removed.
 */
export function Attach({ start, onChange }: { start: Attached[]; onChange: () => void }) {
  const [items, setItems] = useState<Item[]>(() => start.map((a, i) => ({ ...a, key: i, done: 1, stop: new AbortController() })));
  const [errors, setErrors] = useState<string[]>([]);
  const [said, setSaid] = useState("");
  const [over, setOver] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const now = useRef<Item[]>(items);
  const nextKey = useRef(start.length);

  /** The list, for handlers that run between renders too. */
  const change = (f: (all: Item[]) => Item[]) => setItems((now.current = f(now.current)));
  const edit = (key: number, set: Partial<Item>) => change((all) => all.map((i) => (i.key === key ? { ...i, ...set } : i)));

  // Once the list is in the form, where whoever hears of it will look.
  const ready = items.flatMap((i) => i.id ?? []).join();
  const told = useRef(ready);
  useEffect(() => {
    if (told.current === ready) return;
    told.current = ready;
    onChange();
  });

  /** What's being sent is settled. If sending fails, the form is free again. */
  function sending(): boolean {
    const busy = root.current?.closest("form")?.getAttribute("aria-busy") === "true";
    if (busy) setSaid("Wait until the message has been sent.");
    return busy;
  }

  async function add(files: File[]) {
    if (sending()) return;
    setErrors([]);
    const problems: string[] = [];
    const taken: { item: Item; file: File }[] = [];
    let total = now.current.reduce((n, i) => n + i.size, 0);
    for (const f of files) {
      if (now.current.length + taken.length >= LIMITS.mailAttachments) problems.push(`“${f.name}” wasn't added: ${LIMITS.mailAttachments} files at most.`);
      else if (!f.size) problems.push(`“${f.name}” is empty.`);
      else if (total + f.size > LIMITS.attachment) problems.push(`“${f.name}” wasn't added: a message can carry ${LIMITS.attachment / 1_000_000} MB in all.`);
      else {
        total += f.size;
        taken.push({ file: f, item: { key: nextKey.current++, name: f.name, size: f.size, done: 0, stop: new AbortController() } });
      }
    }
    setErrors(problems);
    change((all) => [...all, ...taken.map((t) => t.item)]);
    for (const { item, file } of taken) {
      if (item.stop.signal.aborted) continue;
      try {
        const got = await sendFileSlowly<{ id: string; name: string; size: number }>(`/api/mail/attachments?${new URLSearchParams({ name: file.name })}`, file, (done) => edit(item.key, { done }), item.stop.signal);
        // Removed just as it finished.
        if (item.stop.signal.aborted) takeBack(got.id);
        else {
          edit(item.key, { id: got.id, name: got.name, done: 1 });
          setSaid(`${got.name} attached.`);
        }
      } catch (e) {
        if (item.stop.signal.aborted) continue;
        change((all) => all.filter((i) => i.key !== item.key));
        setErrors((all) => [...all, e instanceof Error ? e.message : `“${file.name}” couldn't be uploaded.`]);
      }
    }
  }

  function remove(item: Item) {
    if (sending()) return;
    item.stop.abort();
    if (item.id) takeBack(item.id);
    change((all) => all.filter((i) => i.key !== item.key));
    setSaid(`${item.name} removed.`);
    button.current?.focus();
  }

  const latest = useRef(add);
  latest.current = add;
  useEffect(() => {
    const form = root.current!.closest("form")!;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(true);
    };
    const onLeave = (e: DragEvent) => !form.contains(e.relatedTarget as Node | null) && setOver(false);
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(false);
      void latest.current([...e.dataTransfer!.files]);
    };
    // Sending now would leave a file out. Caught on the form itself, before React hears of it.
    const onSubmit = (e: Event) => {
      if (now.current.every((i) => i.id)) return;
      e.preventDefault();
      e.stopPropagation();
      setSaid("Wait for the files to finish uploading, then send it.");
    };
    form.addEventListener("dragover", onOver);
    form.addEventListener("dragleave", onLeave);
    form.addEventListener("drop", onDrop);
    form.addEventListener("submit", onSubmit);
    return () => {
      form.removeEventListener("dragover", onOver);
      form.removeEventListener("dragleave", onLeave);
      form.removeEventListener("drop", onDrop);
      form.removeEventListener("submit", onSubmit);
      // The rest stay with the draft. The server clears up any that aren't on one.
      for (const i of now.current) if (!i.id) i.stop.abort();
    };
  }, []);

  return (
    <div ref={root} className={over ? "attach is-over" : "attach"} role="group" aria-label="Attachments">
      <p className="inline">
        <button ref={button} type="button" onClick={() => input.current!.click()}>
          Attach files
        </button>
        <span className="note">or drop them here, up to {LIMITS.attachment / 1_000_000} MB in all</span>
      </p>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        onChange={(e) => {
          const chosen = [...(e.target.files ?? [])];
          e.target.value = "";
          void add(chosen);
        }}
      />
      {items.length > 0 && (
        <ul className="files">
          {items.map((i) => (
            <li key={i.key}>
              <span className="attach__name">{i.name}</span> <span className="count">{bytes(i.size)}</span>
              {i.id ? <input type="hidden" name="attachment" value={i.id} /> : <progress value={i.done} max={1} aria-label={`Uploading ${i.name}`} />}
              <button type="button" className="quiet" aria-label={`Remove ${i.name}`} onClick={() => remove(i)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="note" role="status">
        {said}
      </p>
      {errors.length > 0 && (
        <p className="form-error" role="alert">
          {errors.join(" ")}
        </p>
      )}
    </div>
  );
}
