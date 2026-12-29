"use client";

import { kindLabel, type EntityRef } from "@platform/team/model";
import { each, GONE, hrefOf, isComputed, RATING, sayDuration, type CellValue, type TableField } from "@platform/team/table";
import { createContext, useContext, useEffect, useId, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { searchAll, toRaw, toVisible } from "@/components/mention-input";
import { PickFiles } from "@/components/upload";
import { sendFile, uploadUrl } from "@/lib/send-file";
import { point, setCell } from "./actions";
import { FEW, Words } from "./words";

export interface Person {
  id: string;
  name: string;
}
interface Props {
  databaseId: string;
  rowId: string;
  field: TableField;
  value: CellValue | undefined;
  /** What it points at, where this person may see it. */
  refs: Record<string, EntityRef>;
  people: Person[];
  /** For screen readers: the field and the row. */
  label: string;
  /** Room for several lines. */
  long?: boolean;
  onError(message: string | undefined): void;
}

/** One value that saves itself when it changes. */
export function Cell({ databaseId, rowId, field, value, refs, people, label, long = false, onError }: Props) {
  const [, start] = useTransition();
  const [bad, setBad] = useState(false);
  const save = (v: CellValue | null) =>
    new Promise<boolean>((done) =>
      start(async () => {
        const error = (await reach(() => setCell(databaseId, rowId, field.id, v)))?.error;
        setBad(!!error);
        onError(error);
        done(!error);
      }),
    );
  const same = { "aria-label": label, "aria-invalid": bad || undefined };
  // Worked out from the rest: to read, like for anyone else.
  // So are links to rows of a private database, which only its owner changes.
  if (isComputed(field.type) || field.closed) return <Words field={field} value={value} refs={refs} people={people} long={long} />;
  switch (field.type) {
    case "checkbox":
      return <Tick {...same} value={value === true} save={(v) => save(v || null)} />;
    case "choice":
    case "person": {
      const options = field.type === "choice" ? (field.options ?? []) : people;
      const gone = value !== undefined && !options.some((o) => o.id === value);
      return <Pick {...same} value={String(value ?? "")} options={gone ? [...options, { id: String(value), name: "Former member" }] : options} save={(v) => save(v || null)} />;
    }
    case "choices":
      return <Several {...same} value={each(value).join(",")} options={field.options ?? []} save={(v) => save(v ? v.split(",") : null)} />;
    case "rating":
      return <Pick {...same} value={value === undefined ? "" : String(value)} options={STARS} save={(v) => save(v ? Number(v) : null)} />;
    case "duration":
      return <Typed {...same} type="text" value={value === undefined ? "" : sayDuration(value as number)} long={false} hint="1h 30m" save={(v) => save(v || null)} />;
    case "url":
    case "email":
    case "phone": {
      const href = value === undefined ? undefined : hrefOf(field.type, String(value));
      return (
        <span className="cell__address">
          <Typed {...same} type={field.type} value={value === undefined ? "" : String(value)} long={false} save={(v) => save(v || null)} />
          {href && (
            <a href={href} aria-label={`${GO[field.type]} ${String(value)}`} {...(field.type === "url" ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})}>
              {GO[field.type]}
            </a>
          )}
        </span>
      );
    }
    case "link":
      return <LinkTo label={label} value={value as string | undefined} target={refs[String(value)]} save={save} />;
    case "files":
    case "rows":
      return <Pointers label={label} field={field} databaseId={databaseId} rowId={rowId} value={each(value)} refs={refs} long={long} onError={onError} />;
    default:
      return <Typed {...same} type={field.type === "number" || field.type === "date" ? field.type : "text"} value={value === undefined ? "" : String(value)} long={long} save={(v) => save(v || null)} />;
  }
}

const GO = { url: "Open", email: "Write", phone: "Call" };
const STARS = Array.from({ length: RATING }, (_, i) => ({ id: String(i + 1), name: `${"★".repeat(i + 1)} ${i + 1} of ${RATING}` }));

type Common = { "aria-label": string; "aria-invalid": true | undefined };

type Save<T> = (v: T) => Promise<boolean>;

/** Finishes saving a cell's last edit, and says if that worked. */
type Flush = () => Promise<boolean>;
/** Edits in a table that aren't saved yet. What changes many cells at once lets them finish first, so none comes after it and undoes it. */
export const Unsaved = createContext<Set<Flush> | null>(null);
/** Where files added to a cell go. In a private database they're private too. */
export const FilesGo = createContext<"shared" | "private">("shared");

/**
 * What's shown follows the server, except while it has something unsaved in it.
 * An edit made while an earlier one is being saved isn't replaced by that one.
 */
function useDraft<T>(server: T, save: Save<T>) {
  const [draft, setDraft] = useState(server);
  const [base, setBase] = useState(server);
  const [dirty, setDirty] = useState(false);
  const latest = useRef(server);
  const edits = useRef(0);
  const sent = useRef(0);
  const unsaved = useContext(Unsaved);
  const typed = useRef(server);
  const saving = useRef<Promise<boolean>>(undefined);
  const flush = useRef<Flush>(undefined);
  const settled = () => void (flush.current && unsaved?.delete(flush.current));
  useEffect(
    () => () => {
      if (flush.current) unsaved?.delete(flush.current);
    },
    [unsaved],
  );
  useEffect(() => void (latest.current = server));
  if (server !== base) {
    setBase(server);
    if (!dirty) setDraft(server);
  }
  /** Saves the last edit, unless that's been done. */
  const submit = (v: T) => {
    if (sent.current === edits.current) return;
    const mine = (sent.current = edits.current);
    const before = latest.current;
    saving.current = save(v).then((ok) => {
      if (edits.current !== mine) return ok;
      if (!ok) {
        sent.current = -1;
        return false;
      }
      settled();
      setDirty(false);
      // The server may have tidied it up.
      if (latest.current !== before) setDraft(latest.current);
      return true;
    });
  };
  return {
    draft,
    dirty,
    submit,
    edit(v: T) {
      edits.current++;
      typed.current = v;
      if (flush.current) unsaved?.delete(flush.current);
      flush.current = () => (submit(typed.current), saving.current ?? Promise.resolve(true));
      unsaved?.add(flush.current);
      setDirty(true);
      setDraft(v);
    },
    undo() {
      sent.current = ++edits.current;
      settled();
      setDirty(false);
      setDraft(latest.current);
    },
  };
}

function Typed({ value, save, type, long, hint, ...rest }: Common & { value: string; save: Save<string>; type: "text" | "number" | "date" | "url" | "email" | "phone"; long: boolean; hint?: string }) {
  // Mentions are typed and shown as @names, and saved with their IDs.
  const seen = type === "text" ? toVisible(value) : { text: value, tokens: new Map<string, string>() };
  const { draft, dirty, edit, submit, undo } = useDraft(seen.text, (v) => save(toRaw(v, seen.tokens)));
  const props = {
    ...rest,
    placeholder: hint,
    value: draft,
    onChange: (e: { target: { value: string } }) => edit(e.target.value),
    onBlur: () => submit(draft),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !dirty) return;
      e.stopPropagation();
      undo();
    },
  };
  // A one-line box would drop the line breaks.
  if (type === "text" && (long || draft.includes("\n"))) return <textarea {...props} rows={long ? 3 : 1} maxLength={5000} />;
  return <input {...props} type={type === "date" ? "date" : "text"} inputMode={type === "number" ? "decimal" : type === "phone" ? "tel" : type === "url" || type === "email" ? type : undefined} className={type === "number" ? "is-number" : undefined} maxLength={type === "date" ? undefined : 5000} autoComplete="off" />;
}

function Tick({ value, save, ...rest }: Common & { value: boolean; save: Save<boolean> }) {
  const { draft, edit, submit } = useDraft(value, save);
  return (
    <input
      {...rest}
      type="checkbox"
      checked={draft}
      onChange={(e) => {
        edit(e.target.checked);
        submit(e.target.checked);
      }}
    />
  );
}

function Pick({ value, options, save, ...rest }: Common & { value: string; options: { id: string; name: string }[]; save: Save<string> }) {
  const { draft, edit, submit } = useDraft(value, save);
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  // If the field has become another kind meanwhile, this choice means nothing to it.
  useEffect(() => () => clearTimeout(waiting.current), []);
  return (
    <select
      {...rest}
      value={draft}
      onBlur={() => {
        clearTimeout(waiting.current);
        submit(draft);
      }}
      onChange={(e) => {
        const v = e.target.value;
        edit(v);
        // Going through the list with the arrow keys isn't choosing each one on the way: wait for a pause.
        clearTimeout(waiting.current);
        waiting.current = setTimeout(() => submit(v), 500);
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

/** Any number of choices. Opens a list of boxes to tick, and saves each as it's ticked. */
function Several({ value, options, save, ...rest }: Common & { /** IDs with commas between them. */ value: string; options: { id: string; name: string }[]; save: Save<string> }) {
  const { draft, edit, submit } = useDraft(value, save);
  const [open, setOpen] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const chosen = draft ? draft.split(",") : [];
  const names = options.filter((o) => chosen.includes(o.id)).map((o) => o.name);
  return (
    <span
      className="cell__several"
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button ref={button} type="button" aria-expanded={open} aria-controls={`${id}-list`} aria-invalid={rest["aria-invalid"]} aria-label={`${rest["aria-label"]}: ${names.join(", ") || "nothing chosen"}`} onClick={() => setOpen(!open)}>
        {names.length ? names.map((n) => <span key={n} className="pick">{n}</span>) : "–"}
      </button>
      <span id={`${id}-list`} role="group" aria-label={rest["aria-label"]} hidden={!open}>
        {options.map((o) => (
          <label key={o.id}>
            <input
              type="checkbox"
              checked={chosen.includes(o.id)}
              onChange={(e) => {
                // In the order the choices are in, whichever was ticked first.
                const next = options.filter((x) => (x.id === o.id ? e.target.checked : chosen.includes(x.id))).map((x) => x.id).join(",");
                edit(next);
                submit(next);
              }}
            />
            {o.name}
          </label>
        ))}
        {!options.length && <span className="note">No choices yet. Add some under Fields.</span>}
      </span>
    </span>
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

/** Files, or rows of another database. Each is added and taken out on its own, so two people can do it at once. */
function Pointers({ label, field, databaseId, rowId, value, refs, long, onError }: { label: string; field: TableField; databaseId: string; rowId: string; value: string[]; refs: Record<string, EntityRef>; long: boolean; onError(message: string | undefined): void }) {
  const [picking, setPicking] = useState(false);
  const [all, setAll] = useState(false);
  const home = useContext(FilesGo);
  const [pending, start] = useTransition();
  const box = useRef<HTMLSpanElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current || pending || picking) return;
    refocus.current = false;
    box.current?.querySelector<HTMLElement>(".cell__add")?.focus();
  });
  const set = (to: string, on: boolean) =>
    start(async () => {
      onError((await reach(() => point(databaseId, rowId, field.id, to, on)))?.error);
    });
  const some = all ? value : value.slice(0, FEW);
  const { relation } = field;
  return (
    <span ref={box} className={long ? "cell__points is-long" : "cell__points"} aria-busy={pending || undefined}>
      {some.map((p) => (
        <span key={p} className="cell__point">
          {refs[p] ? <Link href={refs[p].href}>{refs[p].title}</Link> : <span className="note">{GONE}</span>}
          <button
            type="button"
            className="quiet"
            disabled={pending}
            aria-label={`Take out ${refs[p]?.title ?? "this one"}: ${label}`}
            onClick={() => {
              refocus.current = true;
              set(p, false);
            }}
          >
            ×
          </button>
        </span>
      ))}
      {value.length > some.length && (
        <button type="button" className="quiet" onClick={() => setAll(true)}>
          {value.length - some.length} more
        </button>
      )}
      {field.type === "files" ? (
        <PickFiles
          multiple
          className="quiet cell__add"
          onFile={async (f) => {
            const file = await sendFile(uploadUrl(f.name, { home }), f);
            const error = (await reach(() => point(databaseId, rowId, field.id, `file:${file.id}`, true)))?.error;
            if (error) throw new Error(error);
          }}
        >
          Add files…
        </PickFiles>
      ) : picking && relation ? (
        <LinkPicker
          label={label}
          find={async (q, signal) => {
            const res = await fetch(`/api/databases/${relation.database}/rows?${new URLSearchParams({ q, row: rowId, relation: relation.id, side: relation.side })}`, { signal });
            return res.ok ? ((await res.json()) as EntityRef[]) : [];
          }}
          onDone={(e, back) => {
            refocus.current = back;
            setPicking(false);
            if (e) set(`row:${e.id}`, true);
          }}
        />
      ) : (
        <button type="button" className="quiet cell__add" disabled={pending} aria-label={`Add… ${label}`} onClick={() => setPicking(true)}>
          Add…
        </button>
      )}
    </span>
  );
}

function LinkPicker({ label, onDone, find = searchAll }: { label: string; find?: (q: string, signal: AbortSignal) => Promise<EntityRef[]>; onDone(e: EntityRef | null, back: boolean): void }) {
  const id = useId();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<EntityRef[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const look = useRef(find);
  useEffect(() => void (look.current = find));
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const stop = new AbortController();
    const t = setTimeout(() => {
      look.current(q, stop.signal).then(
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
