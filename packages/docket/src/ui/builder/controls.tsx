"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import type { Issue } from "../../schema/structure";

/** Problems for one property, shown under its input and linked to it with aria-describedby. */
export function Problems({ id, issues }: { id: string; issues: Issue[] | undefined }) {
  if (!issues?.length) return null;
  return (
    <ul className="bd-problems" id={id}>
      {issues.map((i, n) => (
        <li key={n} className={i.severity === "warning" ? "bd-problem bd-problem--warning" : "bd-problem"}>
          {i.message}
        </li>
      ))}
    </ul>
  );
}

interface Base {
  label: string;
  hint?: ReactNode;
  issues?: Issue[] | undefined;
}

function Frame({ id, label, hint, issues, children, inline }: Base & { id: string; children: ReactNode; inline?: boolean }) {
  return (
    <div className={inline ? "bd-prop bd-prop--inline" : "bd-prop"}>
      {inline ? null : (
        <label htmlFor={id} className="bd-label">
          {label}
        </label>
      )}
      {children}
      {inline ? (
        <label htmlFor={id} className="bd-label bd-label--inline">
          {label}
        </label>
      ) : null}
      {hint ? (
        <p className="bd-hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
      <Problems id={`${id}-problems`} issues={issues} />
    </div>
  );
}

const describedBy = (id: string, hint: unknown, issues: Issue[] | undefined) => [hint ? `${id}-hint` : "", issues?.length ? `${id}-problems` : ""].filter(Boolean).join(" ") || undefined;

export function TextProp({
  label,
  hint,
  issues,
  value,
  onChange,
  multiline,
  code,
  placeholder,
  disabled,
}: Base & { value: string | undefined; onChange(v: string): void; multiline?: boolean; code?: boolean; placeholder?: string; disabled?: boolean }) {
  const id = useId();
  const common = {
    id,
    value: value ?? "",
    placeholder,
    disabled,
    spellCheck: code ? false : undefined,
    className: code ? "bd-input bd-input--code" : "bd-input",
    "aria-invalid": issues?.some((i) => i.severity !== "warning") || undefined,
    "aria-describedby": describedBy(id, hint, issues),
  };
  return (
    <Frame id={id} label={label} hint={hint} issues={issues}>
      {multiline ? (
        <textarea {...common} rows={code ? 3 : 4} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input {...common} onChange={(e) => onChange(e.target.value)} />
      )}
    </Frame>
  );
}

export function NumberProp({ label, hint, issues, value, onChange, step }: Base & { value: number | undefined; onChange(v: number | undefined): void; step?: number }) {
  const id = useId();
  return (
    <Frame id={id} label={label} hint={hint} issues={issues}>
      <input
        id={id}
        className="bd-input bd-input--short"
        type="number"
        step={step ?? "any"}
        value={value ?? ""}
        aria-describedby={describedBy(id, hint, issues)}
        onChange={(e) => onChange(e.target.value === "" || Number.isNaN(e.target.valueAsNumber) ? undefined : e.target.valueAsNumber)}
      />
    </Frame>
  );
}

export function BoolProp({ label, hint, issues, value, onChange, disabled }: Base & { value: boolean | undefined; onChange(v: boolean): void; disabled?: boolean }) {
  const id = useId();
  return (
    <Frame id={id} label={label} hint={hint} issues={issues} inline>
      <input id={id} type="checkbox" className="bd-check" checked={!!value} disabled={disabled} aria-describedby={describedBy(id, hint, issues)} onChange={(e) => onChange(e.target.checked)} />
    </Frame>
  );
}

export function SelectProp<T extends string>({
  label,
  hint,
  issues,
  value,
  options,
  onChange,
  disabled,
}: Base & { value: T | undefined; options: readonly { value: T | ""; label: string }[]; onChange(v: T | undefined): void; disabled?: boolean }) {
  const id = useId();
  return (
    <Frame id={id} label={label} hint={hint} issues={issues}>
      <select id={id} className="bd-input" value={value ?? ""} disabled={disabled} aria-describedby={describedBy(id, hint, issues)} onChange={(e) => onChange((e.target.value || undefined) as T | undefined)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Frame>
  );
}

const parseList = (v: string) =>
  v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/** A comma-separated list, e.g. statuses or accepted file types. Keeps what's typed (commas, spaces) until it means something else. */
export function ListProp({ label, hint, issues, value, onChange }: Base & { value: readonly string[] | undefined; onChange(v: string[] | undefined): void }) {
  const joined = (value ?? []).join(", ");
  const [text, setText] = useState(joined);
  // Undo, redo or another edit changed the list: show it.
  useEffect(() => {
    setText((t) => (parseList(t).join(", ") === joined ? t : joined));
  }, [joined]);
  return (
    <TextProp
      label={label}
      hint={hint}
      issues={issues}
      code
      value={text}
      onChange={(v) => {
        setText(v);
        const list = parseList(v);
        onChange(list.length ? list : undefined);
      }}
    />
  );
}
