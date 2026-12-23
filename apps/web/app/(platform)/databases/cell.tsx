"use client";

import { kindLabel, type EntityRef } from "@platform/team/model";
import { GONE, type CellValue, type TableField } from "@platform/team/table";
import { useEffect, useId, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { searchAll, toRaw, toVisible } from "@/components/mention-input";
import { setCell } from "./actions";

export interface Person {
  id: string;
  name: string;
}
interface Props {
  databaseId: string;
  rowId: string;
  field: TableField;
  value: CellValue | undefined;
  /** What a link points at, if this person may see it. */
  target?: EntityRef | undefined;
  people: Person[];
  /** For screen readers: the field and the row. */
  label: string;
  /** Room for several lines. */
  long?: boolean;
  onError(message: string | undefined): void;
}

/** One value that saves itself when it changes. */
export function Cell({ databaseId, rowId, field, value, target, people, label, long = false, onError }: Props) {
  const [, start] = useTransition();
  const [bad, setBad] = useState(false);
  const save = (v: CellValue | null) =>
    start(async () => {
      const error = (await reach(() => setCell(databaseId, rowId, field.id, v)))?.error;
      setBad(!!error);
      onError(error);
    });
  const same = { "aria-label": label, "aria-invalid": bad || undefined };
  switch (field.type) {
    case "checkbox":
      return <Tick {...same} value={value === true} save={(v) => save(v || null)} />;
    case "choice":
    case "person": {
      const options = field.type === "choice" ? (field.options ?? []) : people;
      const gone = value !== undefined && !options.some((o) => o.id === value);
      return <Pick {...same} value={String(value ?? "")} options={gone ? [...options, { id: String(value), name: "Former member" }] : options} save={(v) => save(v || null)} />;
    }
    case "link":
      return <LinkTo label={label} value={value as string | undefined} target={target} save={save} />;
    default:
      return <Typed {...same} type={field.type} value={value === undefined ? "" : String(value)} long={long} save={(v) => save(v || null)} />;
  }
}

type Common = { "aria-label": string; "aria-invalid": true | undefined };

/** What's shown follows the server, except while it has something unsaved in it. */
function useDraft<T>(server: T) {
  const [draft, setDraft] = useState(server);
  const [base, setBase] = useState(server);
  if (server !== base) {
    setBase(server);
    if (draft === base) setDraft(server);
  }
  return [draft, setDraft] as const;
}

function Typed({ value, save, type, long, ...rest }: Common & { value: string; save(v: string): void; type: "text" | "number" | "date"; long: boolean }) {
  // Mentions are typed and shown as @names, and saved with their IDs.
  const seen = type === "text" ? toVisible(value) : { text: value, tokens: new Map<string, string>() };
  const [draft, setDraft] = useDraft(seen.text);
  const sent = useRef(seen.text);
  const props = {
    ...rest,
    value: draft,
    onFocus: () => void (sent.current = seen.text),
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: () => {
      if (draft === sent.current) return;
      sent.current = draft;
      save(toRaw(draft, seen.tokens));
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== "Escape" || draft === seen.text) return;
      e.stopPropagation();
      setDraft(seen.text);
    },
  };
  // A one-line box would drop the line breaks.
  if (type === "text" && (long || draft.includes("\n"))) return <textarea {...props} rows={long ? 3 : 1} maxLength={5000} />;
  return <input {...props} type={type === "date" ? "date" : "text"} inputMode={type === "number" ? "decimal" : undefined} className={type === "number" ? "is-number" : undefined} maxLength={type === "date" ? undefined : 5000} autoComplete="off" />;
}

function Tick({ value, save, ...rest }: Common & { value: boolean; save(v: boolean): void }) {
  const [draft, setDraft] = useDraft(value);
  return (
    <input
      {...rest}
      type="checkbox"
      checked={draft}
      onChange={(e) => {
        setDraft(e.target.checked);
        save(e.target.checked);
      }}
    />
  );
}

function Pick({ value, options, save, ...rest }: Common & { value: string; options: { id: string; name: string }[]; save(v: string): void }) {
  const [draft, setDraft] = useDraft(value);
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; go(): void }>(undefined);
  // Going through the list with the arrow keys isn't choosing each one on the way: wait for a pause.
  const flush = () => {
    if (!waiting.current) return;
    clearTimeout(waiting.current.timer);
    waiting.current.go();
  };
  return (
    <select
      {...rest}
      value={draft}
      onBlur={flush}
      onChange={(e) => {
        const v = e.target.value;
        setDraft(v);
        clearTimeout(waiting.current?.timer);
        const go = () => {
          waiting.current = undefined;
          save(v);
        };
        waiting.current = { go, timer: setTimeout(go, 500) };
      }}
    >
      <option value="">–</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  );
}

function LinkTo({ label, value, target, save }: { label: string; value: string | undefined; target: EntityRef | undefined; save(v: string | null): void }) {
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<{ value: string | undefined; target?: EntityRef } | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const refocus = useRef(false);
  // Until the page has caught up, show what was just chosen.
  if (chosen && chosen.value === value) setChosen(null);
  const now = chosen ? chosen.value : value;
  const shown = chosen ? chosen.target : target;
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    box.current?.querySelector<HTMLElement>("a, button")?.focus();
  });
  if (picking)
    return (
      <LinkPicker
        label={label}
        onDone={(e, back) => {
          refocus.current = back;
          setPicking(false);
          if (!e) return;
          setChosen({ value: `${e.kind}:${e.id}`, target: e });
          save(`${e.kind}:${e.id}`);
        }}
      />
    );
  return (
    <span ref={box} className="cell__link">
      {now ? (
        <>
          {shown ? (
            <Link href={shown.href} className={shown.done ? "is-done" : undefined}>
              {shown.title}
            </Link>
          ) : (
            <span className="note">{GONE}</span>
          )}
          <button
            type="button"
            className="quiet"
            aria-label={`Remove link: ${label}`}
            onClick={() => {
              refocus.current = true;
              setChosen({ value: undefined });
              save(null);
            }}
          >
            ×
          </button>
        </>
      ) : (
        <button type="button" className="quiet" aria-label={`Link… ${label}`} onClick={() => setPicking(true)}>
          Link…
        </button>
      )}
    </span>
  );
}

function LinkPicker({ label, onDone }: { label: string; onDone(e: EntityRef | null, back: boolean): void }) {
  const id = useId();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<EntityRef[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const stop = new AbortController();
    const t = setTimeout(() => {
      searchAll(q, stop.signal).then(
        (r) => {
          setFound(r.slice(0, 8));
          setActive(0);
        },
        () => {},
      );
    }, 120);
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [q]);
  return (
    <span className="cell__pick">
      <input
        ref={input}
        role="combobox"
        aria-label={label}
        aria-expanded={found.length > 0}
        aria-autocomplete="list"
        aria-controls={`${id}-list`}
        aria-activedescendant={found.length ? `${id}-${active}` : undefined}
        placeholder="Search…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onBlur={() => onDone(null, false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (found.length) setActive((active + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (found[active]) onDone(found[active], true);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            onDone(null, true);
          }
        }}
      />
      <ul className="menu" role="listbox" id={`${id}-list`} aria-label="Things to link to" hidden={!found.length}>
        {found.map((e, i) => (
          <li key={`${e.kind}:${e.id}`} id={`${id}-${i}`} role="option" aria-selected={i === active} onMouseDown={(ev) => (ev.preventDefault(), onDone(e, true))}>
            <span className="kind">{kindLabel(e.kind)}</span>
            <span className="menu__title">{e.title}</span>
            <span className="menu__detail">{e.detail}</span>
          </li>
        ))}
      </ul>
    </span>
  );
}
