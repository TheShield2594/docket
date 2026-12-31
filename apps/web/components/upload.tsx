"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { sendFile, uploadUrl, type Uploaded } from "../lib/send-file";

/** A button that opens the file picker and hands over what's chosen, one file at a time. `take` is given a way to hand over files that came some other way, such as being pasted. */
export function PickFiles({ children, onFile, multiple = false, disabled = false, className, accept, onBusy, take }: { children: ReactNode; onFile: (f: File) => Promise<string | void>; multiple?: boolean; disabled?: boolean; className?: string; accept?: string; onBusy?: (busy: boolean) => void; take?: RefObject<((files: File[]) => void) | null> }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState("");
  const [said, setSaid] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const queue = useRef<File[]>([]);
  const running = useRef(false);
  const go = async (files: File[]) => {
    queue.current.push(...files);
    if (running.current || !files.length) return;
    running.current = true;
    setErrors([]);
    setSaid("");
    onBusy?.(true);
    for (let f = queue.current.shift(); f; f = queue.current.shift()) {
      setBusy(f.name);
      try {
        setSaid((await onFile(f)) ?? "");
      } catch (x) {
        const said = x instanceof Error ? x.message : "That didn't work. Try again.";
        setErrors((all) => [...all, said]);
      }
    }
    running.current = false;
    setBusy("");
    onBusy?.(false);
  };
  useEffect(() => {
    if (!take) return;
    take.current = (files) => void go(files);
    return () => void (take.current = null);
  });
  return (
    <>
      <button type="button" className={className} disabled={disabled || !!busy} onClick={() => input.current!.click()}>
        {children}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        accept={accept}
        onChange={(e) => {
          const chosen = [...(e.target.files ?? [])];
          e.target.value = "";
          void go(chosen);
        }}
      />
      <span className="note" role="status">
        {busy ? `Uploading ${busy}…` : said}
      </span>
      {errors.length > 0 && (
        <span className="form-error" role="alert">
          {errors.join(" ")}
        </span>
      )}
    </>
  );
}

const OVER = "Saved. The workspace is now over its storage allowance.";

/** Uploads into a folder or space, from the button or by dropping files on the list. */
export function UploadArea({ where, children }: { where: Record<string, string>; children: ReactNode }) {
  const router = useRouter();
  const [over, setOver] = useState(false);
  const [dropped, setDropped] = useState<{ busy?: string; errors: string[] }>({ errors: [] });
  const send = async (f: File) => {
    const r = await sendFile<Uploaded>(uploadUrl(f.name, where), f);
    router.refresh();
    return r.overLimit ? OVER : undefined;
  };
  return (
    <div
      className={over ? "drop is-over" : "drop"}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
      onDrop={async (e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(false);
        const errors: string[] = [];
        for (const f of [...e.dataTransfer.files]) {
          setDropped({ busy: f.name, errors });
          await send(f).catch((x: unknown) => errors.push(x instanceof Error ? x.message : `“${f.name}” couldn't be uploaded.`));
        }
        setDropped({ errors });
      }}
    >
      <p className="inline">
        <PickFiles onFile={send} multiple className="button--primary">
          Upload files
        </PickFiles>
        <span className="note">{dropped.busy ? `Uploading ${dropped.busy}…` : "or drop them here"}</span>
      </p>
      {dropped.errors.length > 0 && (
        <p className="form-error" role="alert">
          {dropped.errors.join(" ")}
        </p>
      )}
      {children}
    </div>
  );
}

export function NewVersion({ id }: { id: string }) {
  const router = useRouter();
  return (
    <p className="inline">
      <PickFiles
        onFile={async (f) => {
          const { overLimit } = await sendFile<{ overLimit: boolean }>(`/api/files/${id}`, f);
          router.refresh();
          return overLimit ? OVER : "Saved as the newest version.";
        }}
      >
        Upload a new version
      </PickFiles>
    </p>
  );
}
