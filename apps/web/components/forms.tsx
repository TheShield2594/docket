"use client";

import { useRef, useState, useTransition, type ComponentProps, type ReactNode } from "react";

type Result = { error?: string } | void;
/** Losing the connection shouldn't lose the page. Anything else (such as a redirect) carries on as normal. */
export async function reach(run: () => Promise<Result>): Promise<Result> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof TypeError) return { error: "Couldn't reach the server. Check your connection and try again." };
    throw e;
  }
}
type Action = (data: FormData) => Promise<Result>;

/** What a field says when its form has just been emptied. */
const untouched = (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string => (el instanceof HTMLSelectElement ? (([...el.options].find((o) => o.defaultSelected) ?? el.options[0])?.value ?? "") : el.defaultValue);

/** Puts back what was sent, unless something new has been typed or chosen since. `touched` has the names of boxes that were. */
function restore(form: HTMLFormElement, data: FormData, touched: ReadonlySet<string>) {
  for (const el of form.elements) {
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      if (!touched.has(el.name)) el.checked = data.getAll(el.name).includes(el.value);
    }
    else if ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && el.type !== "hidden" && el.name && data.has(el.name) && el.value === untouched(el)) el.value = String(data.get(el.name));
  }
  form.dispatchEvent(new CustomEvent("restore", { detail: data }));
}

/**
 * A form that runs a server action, stays put, and shows any problem beside
 * itself without losing what was typed. `auto` saves as soon as a field changes.
 * `reset` empties it straight away, ready for the next one.
 */
export function ActionForm({ action, auto = false, reset = false, onDone, children, ...rest }: Omit<ComponentProps<"form">, "action" | "onSubmit"> & { action: Action; auto?: boolean; reset?: boolean; onDone?: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const ref = useRef<HTMLFormElement>(null);
  return (
    <form
      {...rest}
      ref={ref}
      // For when it's sent before the page's script has loaded. Without this the browser would put what was typed, passwords too, in the address.
      action={action as (data: FormData) => Promise<void>}
      aria-busy={pending}
      onChange={auto ? () => ref.current!.requestSubmit() : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        // Don't do the same thing twice. An automatic save has newer values, and an emptied form has something new.
        if (pending && !auto && !reset) return;
        const form = e.currentTarget;
        const data = new FormData(form, (e.nativeEvent as SubmitEvent).submitter);
        const touched = new Set<string>();
        const note = (c: Event) => void touched.add((c.target as HTMLInputElement).name);
        if (reset) {
          form.dispatchEvent(new CustomEvent("sending", { detail: data }));
          form.reset();
          form.addEventListener("input", note);
        }
        start(async () => {
          const result = await reach(() => action(data)).finally(() => form.removeEventListener("input", note));
          setError(result?.error);
          if (result?.error) return void (reset && restore(form, data, touched));
          if (reset) form.dispatchEvent(new CustomEvent("sent", { detail: data }));
          onDone?.();
        });
      }}
    >
      {children}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** A button that runs one server action. `hotkey` is pressed on the selected row, or on the page. */
export function ActionButton({ action, hotkey, confirm, children, className, ...rest }: Omit<ComponentProps<"button">, "action" | "onClick"> & { action: () => Promise<Result>; hotkey?: string; confirm?: string | undefined; children: ReactNode }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <>
      <button
        type="button"
        {...rest}
        className={className}
        data-hotkey={hotkey}
        disabled={pending}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return;
          start(async () => setError((await reach(action))?.error));
        }}
      >
        {children}
      </button>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
