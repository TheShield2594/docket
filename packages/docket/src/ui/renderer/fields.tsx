import { useId, useRef, useState, type ReactNode } from "react";
import type { RowRef } from "../../engine/evaluate";
import type { CalculatedField, ContentField, Field, FileField, GroupField } from "../../schema/fields";
import { isLocked } from "../../schema/fields";
import { OTHER_OPTION_VALUE, otherTextKey } from "../../schema/ids";
import type { FileRef } from "../../schema/response";
import { getAnswer, rowsOf, type Answers, type Slot } from "./answers";
import { domId, errorKey } from "./dom";
import { formatCalculated, parseNumberInput } from "./format";
import { answerText } from "./receipt-text";
import { AddressInput, RankingInput, RatingInput, SignatureInput } from "./special";

/** What every control needs from the form. */
export interface FieldContext {
  answers: Answers;
  set(slot: Slot, value: unknown): void;
  /** Visible / required state for a field, in a row if `at` is given. */
  stateOf(fieldId: string, at?: RowRef): { visible: boolean; required: boolean; value: unknown };
  render(text: string, at?: RowRef): string;
  /** In the builder, where a locked question can be answered so that logic can be tried out. */
  preview: boolean;
  errorFor(key: string): string | undefined;
  addRow(group: GroupField): void;
  removeRow(group: GroupField, rowIndex: number): void;
  upload(field: FileField, file: File): Promise<FileRef>;
}

const describedBy = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

function Hint({ id, text }: { id: string; text: string }) {
  return (
    <p id={id} className="dk-hint">
      {text}
    </p>
  );
}

function ErrorText({ id, text }: { id: string; text: string }) {
  return (
    <p id={id} className="dk-error-text">
      <span className="dk-visually-hidden">Error:</span>{" "}
      {text}
    </p>
  );
}

/** Paragraphs from plain text: a blank line starts a new paragraph. No HTML is ever interpreted. */
function Paragraphs({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/\n\s*\n/)
        .filter((p) => p.trim())
        .map((p, i) => (
          <p key={i}>
            {p.split("\n").map((line, j, all) => (
              <span key={j}>
                {line}
                {j < all.length - 1 && <br />}
              </span>
            ))}
          </p>
        ))}
    </>
  );
}

interface ControlProps {
  field: Field;
  ctx: FieldContext;
  at?: RowRef | undefined;
  /** For a repeating group shown a row at a time. */
  onlyRow?: number | undefined;
}

/** One field: label, hint, error and control. Renders nothing if the field is hidden. */
export function FieldView({ field, ctx, at, onlyRow }: ControlProps) {
  const s = ctx.stateOf(field.id, at);
  if (!s.visible) return null;
  const width = "width" in field && field.width === "half" ? " dk-field--half" : "";

  if (field.type === "hidden") return null;
  if (field.type === "content") return <ContentView field={field} ctx={ctx} at={at} width={width} />;
  if (field.type === "calculated") return <CalculatedView field={field} ctx={ctx} at={at} value={s.value} width={width} />;
  if (field.type === "group") return <GroupView field={field} ctx={ctx} required={s.required} onlyRow={onlyRow} />;
  if (isLocked(field) && !ctx.preview) return <LockedView field={field} ctx={ctx} required={s.required} width={width} />;

  const key = errorKey(field.id, at?.group, at?.rowIndex);
  const id = domId(key);
  const error = ctx.errorFor(key);
  const hintId = field.description ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const label = (
    <>
      {ctx.render(field.label, at)}
      {!s.required && <span className="dk-optional"> (optional)</span>}
    </>
  );
  const slot: Slot = { key: field.id, ...(at ? { group: at.group, rowIndex: at.rowIndex } : {}) };
  const value = getAnswer(ctx.answers, slot);
  const common = {
    id,
    name: key,
    "aria-describedby": describedBy(hintId, errorId),
    "aria-invalid": error ? true : undefined,
    "aria-required": s.required || undefined,
  } as const;
  const hint = field.description ? <Hint id={hintId!} text={ctx.render(field.description, at)} /> : null;
  const err = error ? <ErrorText id={errorId!} text={error} /> : null;
  const wrap = (children: ReactNode, group = false) => (
    <div className={`dk-field${error ? " dk-field--error" : ""}${width}`}>
      {group ? (
        <fieldset className="dk-fieldset" aria-describedby={describedBy(hintId, errorId)}>
          <legend className="dk-label">{label}</legend>
          {hint}
          {err}
          {children}
        </fieldset>
      ) : (
        <>
          <label className="dk-label" htmlFor={id}>
            {label}
          </label>
          {hint}
          {err}
          {children}
        </>
      )}
    </div>
  );

  switch (field.type) {
    case "text":
    case "email":
    case "phone": {
      const type = field.type === "email" ? "email" : field.type === "phone" ? "tel" : "text";
      return wrap(
        <input
          {...common}
          className="dk-input"
          type={type}
          value={typeof value === "string" ? value : ""}
          placeholder={field.placeholder}
          autoComplete={field.autocomplete ?? (field.type === "email" ? "email" : field.type === "phone" ? "tel" : "off")}
          spellCheck={field.type === "text" ? undefined : false}
          maxLength={field.type !== "phone" ? field.maxLength : undefined}
          onChange={(e) => ctx.set(slot, e.target.value)}
        />,
      );
    }
    case "long_text":
      return wrap(
        <>
          <textarea
            {...common}
            className="dk-input dk-textarea"
            rows={field.rows ?? 5}
            value={typeof value === "string" ? value : ""}
            placeholder={field.placeholder}
            onChange={(e) => ctx.set(slot, e.target.value)}
          />
          {field.maxLength !== undefined && <CharactersLeft text={typeof value === "string" ? value : ""} max={field.maxLength} />}
        </>,
      );
    case "number":
      return wrap(<NumberInput common={common} value={value} prefix={field.prefix} suffix={field.suffix} onChange={(v) => ctx.set(slot, v)} />);
    case "date":
      return wrap(
        <input
          {...common}
          className="dk-input dk-input--date"
          type="date"
          value={typeof value === "string" ? value : ""}
          autoComplete={field.autocomplete}
          onChange={(e) => ctx.set(slot, e.target.value)}
        />,
      );
    case "time":
      return wrap(
        <input {...common} className="dk-input dk-input--date" type="time" value={typeof value === "string" ? value : ""} onChange={(e) => ctx.set(slot, e.target.value)} />,
      );
    case "rating":
      return wrap(<RatingInput field={field} common={common} value={value} onChange={(v) => ctx.set(slot, v)} />, true);
    case "ranking":
      return wrap(<RankingInput field={field} common={common} value={value} onChange={(v) => ctx.set(slot, v)} />, true);
    case "address":
      return wrap(<AddressInput field={field} common={common} value={value} onChange={(v) => ctx.set(slot, v)} />, true);
    case "signature":
      return wrap(<SignatureInput field={field} common={common} value={value} onChange={(v) => ctx.set(slot, v)} />, true);
    case "dropdown":
      return wrap(
        <select {...common} className="dk-input dk-select" value={typeof value === "string" ? value : ""} onChange={(e) => ctx.set(slot, e.target.value)}>
          <option value="">Choose…</option>
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>,
      );
    case "single_choice":
    case "multi_choice": {
      const multi = field.type === "multi_choice";
      const chosen = multi ? (Array.isArray(value) ? (value as string[]) : []) : typeof value === "string" ? [value] : [];
      const options = [...field.options, ...(field.allowOther ? [{ value: OTHER_OPTION_VALUE, label: "Other" }] : [])];
      const toggle = (v: string, on: boolean) => {
        if (!multi) return ctx.set(slot, v);
        const next = on ? [...chosen.filter((x) => x !== v), v] : chosen.filter((x) => x !== v);
        ctx.set(slot, field.options.map((o) => o.value).concat(OTHER_OPTION_VALUE).filter((x) => next.includes(x)));
      };
      const otherSlot: Slot = { ...slot, key: otherTextKey(field.id) };
      const otherKey = errorKey(otherTextKey(field.id), at?.group, at?.rowIndex);
      return wrap(
        <div className="dk-choices">
          {options.map((o, i) => {
            const optionId = i === 0 ? id : `${id}-${i}`;
            const checked = chosen.includes(o.value);
            return (
              <div key={o.value} className="dk-choice">
                <input
                  id={optionId}
                  name={key}
                  type={multi ? "checkbox" : "radio"}
                  className="dk-choice__input"
                  value={o.value}
                  checked={checked}
                  aria-invalid={error ? true : undefined}
                  onChange={(e) => toggle(o.value, e.target.checked)}
                />
                <label htmlFor={optionId} className="dk-choice__label">
                  {o.label}
                </label>
                {o.value === OTHER_OPTION_VALUE && checked && (
                  <div className="dk-choice__other">
                    <label htmlFor={domId(otherKey)} className="dk-label dk-label--small">
                      Say what &ldquo;Other&rdquo; is
                    </label>
                    <input
                      id={domId(otherKey)}
                      name={otherKey}
                      className="dk-input"
                      value={String(getAnswer(ctx.answers, otherSlot) ?? "")}
                      onChange={(e) => ctx.set(otherSlot, e.target.value)}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>,
        true,
      );
    }
    case "checkbox":
      return (
        <div className={`dk-field${error ? " dk-field--error" : ""}${width}`}>
          {field.checkedLabel ? (
            <fieldset className="dk-fieldset" aria-describedby={describedBy(hintId, errorId)}>
              <legend className="dk-label">{label}</legend>
              {hint}
              {err}
              <div className="dk-choice">
                <input {...common} type="checkbox" className="dk-choice__input" checked={value === true} onChange={(e) => ctx.set(slot, e.target.checked || undefined)} />
                <label htmlFor={id} className="dk-choice__label">
                  {ctx.render(field.checkedLabel, at)}
                </label>
              </div>
            </fieldset>
          ) : (
            <>
              {hint}
              {err}
              <div className="dk-choice">
                <input {...common} type="checkbox" className="dk-choice__input" checked={value === true} onChange={(e) => ctx.set(slot, e.target.checked || undefined)} />
                <label htmlFor={id} className="dk-choice__label">
                  {label}
                </label>
              </div>
            </>
          )}
        </div>
      );
    case "file":
      return wrap(<FileInput field={field} ctx={ctx} slot={slot} common={common} value={value} />);
  }
}

function CharactersLeft({ text, max }: { text: string; max: number }) {
  const left = max - [...text].length;
  return (
    <p className={`dk-hint dk-count${left < 0 ? " dk-count--over" : ""}`} aria-live="polite">
      {left >= 0 ? `${left} ${left === 1 ? "character" : "characters"} left` : `${-left} ${left === -1 ? "character" : "characters"} too many`}
    </p>
  );
}

export type Common = { id: string; name: string; "aria-describedby"?: string | undefined; "aria-invalid"?: true | undefined; "aria-required"?: true | undefined };

/** A text box for numbers: avoids the browser's number spinner and keeps what was typed while it's being typed. */
function NumberInput({ common, value, prefix, suffix, onChange }: { common: Common; value: unknown; prefix?: string | undefined; suffix?: string | undefined; onChange(v: unknown): void }) {
  const [raw, setRaw] = useState(value === undefined || value === null ? "" : String(value));
  const shown = parseNumberInput(raw) === value || (raw === "" && value === undefined) ? raw : value === undefined || value === null ? "" : String(value);
  return (
    <div className="dk-affix">
      {prefix && <span className="dk-affix__part" aria-hidden="true">{prefix}</span>}
      <input
        {...common}
        className="dk-input dk-input--number"
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={shown}
        onChange={(e) => {
          setRaw(e.target.value);
          onChange(parseNumberInput(e.target.value));
        }}
      />
      {suffix && <span className="dk-affix__part" aria-hidden="true">{suffix}</span>}
    </div>
  );
}

function ContentView({ field, ctx, at, width }: { field: ContentField; ctx: FieldContext; at?: RowRef | undefined; width: string }) {
  return (
    <div className={`dk-content${width}`}>
      {field.label && <h3 className="dk-content__title">{ctx.render(field.label, at)}</h3>}
      <Paragraphs text={ctx.render(field.body, at)} />
    </div>
  );
}

function CalculatedView({ field, ctx, at, value, width }: { field: CalculatedField; ctx: FieldContext; at?: RowRef | undefined; value: unknown; width: string }) {
  const id = domId(errorKey(field.id, at?.group, at?.rowIndex));
  if (field.display === "hidden") return null;
  const text = formatCalculated(field, value);
  return (
    <div className={`dk-field dk-calculated${width}`}>
      <span className="dk-label" id={`${id}-label`}>
        {ctx.render(field.label, at)}
      </span>
      {field.description && <p className="dk-hint">{ctx.render(field.description, at)}</p>}
      <output className="dk-calculated__value" aria-labelledby={`${id}-label`}>
        {text || <span className="dk-hint">Worked out from your answers</span>}
      </output>
    </div>
  );
}

/** An answer that came with the link. It isn't a control: the server takes nothing else for it anyway. */
function LockedView({ field, ctx, required, width }: { field: Field; ctx: FieldContext; required: boolean; width: string }) {
  const id = domId(field.id);
  const error = ctx.errorFor(field.id);
  const known = ctx.answers[field.id] !== undefined;
  if (!known && !required) return null;
  return (
    <div className={`dk-field dk-locked${error ? " dk-field--error" : ""}${width}`}>
      <span className="dk-label" id={`${id}-label`}>
        {ctx.render(field.label ?? field.id)}
      </span>
      {"description" in field && field.description && <p className="dk-hint">{ctx.render(field.description)}</p>}
      {error && <ErrorText id={`${id}-error`} text={error} />}
      <div id={id} role="group" tabIndex={-1} aria-labelledby={`${id}-label`} aria-describedby={error ? `${id}-error` : undefined} className="dk-locked__value">
        {known ? answerText(field, ctx.answers) : !error && "This is filled in by the link you were sent. Open the form from that link."}
      </div>
    </div>
  );
}

function GroupView({ field, ctx, required, onlyRow }: { field: GroupField; ctx: FieldContext; required: boolean; onlyRow?: number | undefined }) {
  const rows = rowsOf(ctx.answers, field.id);
  const id = domId(field.id);
  const error = ctx.errorFor(field.id);
  const hintId = field.description ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const addRef = useRef<HTMLButtonElement>(null);
  const full = field.maxRows !== undefined && rows.length >= field.maxRows;
  const rowName = (i: number) => (field.rowLabel ? ctx.render(field.rowLabel, { group: field.id, rowIndex: i }) : `${field.label} ${i + 1}`);

  return (
    <div className={`dk-field dk-group${error ? " dk-field--error" : ""}`}>
      <fieldset className="dk-fieldset" aria-describedby={describedBy(hintId, errorId)}>
        <legend className="dk-label dk-label--group">
          {ctx.render(field.label)}
          {!required && !(field.minRows && field.minRows > 0) && <span className="dk-optional"> (optional)</span>}
        </legend>
        {field.description && <Hint id={hintId!} text={ctx.render(field.description)} />}
        {error && <ErrorText id={errorId!} text={error} />}
        {/* The error summary links here when the group itself has a problem. */}
        <span id={id} tabIndex={-1} />
        {rows.map((row, i) => {
          if (onlyRow !== undefined && i !== onlyRow) return null;
          const rowError = ctx.errorFor(`${field.id}[${i}]`);
          return (
            <fieldset key={row._rowId} className="dk-row" id={domId(`${field.id}[${i}]`)} tabIndex={-1}>
              <legend className="dk-row__title">{rowName(i)}</legend>
              {rowError && <ErrorText id={`${domId(`${field.id}[${i}]`)}-error`} text={rowError} />}
              <div className="dk-grid">
                {field.fields.map((child) => (
                  <FieldView key={child.id} field={child} ctx={ctx} at={{ group: field.id, rowIndex: i }} />
                ))}
              </div>
              {rows.length > (field.minRows ?? 0) && (
                <button
                  type="button"
                  className="dk-button dk-button--secondary dk-row__remove"
                  onClick={() => {
                    ctx.removeRow(field, i);
                    requestAnimationFrame(() => addRef.current?.focus());
                  }}
                >
                  Remove <span className="dk-visually-hidden">{rowName(i)}</span>
                </button>
              )}
            </fieldset>
          );
        })}
        {/* A row at a time, it comes after the last. */}
        <p hidden={onlyRow !== undefined && onlyRow < rows.length - 1}>
          <button ref={addRef} type="button" className="dk-button dk-button--secondary" disabled={full} onClick={() => ctx.addRow(field)}>
            {field.addLabel ?? (rows.length ? "Add another" : "Add")}
          </button>
          {full && <span className="dk-hint"> You can add up to {field.maxRows}.</span>}
        </p>
      </fieldset>
    </div>
  );
}

function FileInput({ field, ctx, slot, common, value }: { field: FileField; ctx: FieldContext; slot: Slot; common: Common; value: unknown }) {
  const files = Array.isArray(value) ? (value as FileRef[]) : [];
  const max = field.maxFiles ?? 1;
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const statusId = useId();

  async function choose(list: FileList | null) {
    if (!list?.length) return;
    setProblem(null);
    let current = files;
    for (const file of Array.from(list)) {
      if (current.length >= max) {
        setProblem(max === 1 ? "You can upload one file. Remove it to choose another." : `You can upload up to ${max} files.`);
        break;
      }
      setBusy(`Uploading ${file.name}…`);
      try {
        const ref = await ctx.upload(field, file);
        current = [...current, ref];
        ctx.set(slot, current);
      } catch (e) {
        setProblem((e as Error).message);
        break;
      }
    }
    setBusy(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <div className="dk-file">
      {files.length > 0 && (
        <ul className="dk-file__list" aria-label="Uploaded files">
          {files.map((f) => (
            <li key={f.fileId} className="dk-file__item">
              <span>
                {f.name} <span className="dk-hint">({formatSize(f.size)})</span>
              </span>
              <button
                type="button"
                className="dk-button dk-button--link"
                onClick={() => ctx.set(slot, files.filter((x) => x.fileId !== f.fileId))}
              >
                Remove <span className="dk-visually-hidden">{f.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.length < max && (
        <input
          {...common}
          ref={inputRef}
          type="file"
          className="dk-file__input"
          multiple={max - files.length > 1}
          accept={field.accept?.join(",")}
          aria-describedby={describedBy(common["aria-describedby"], statusId)}
          disabled={busy !== null}
          onChange={(e) => void choose(e.target.files)}
        />
      )}
      <p id={statusId} className={problem ? "dk-error-text" : "dk-hint"} role="status">
        {busy ?? problem ?? fileRules(field)}
      </p>
    </div>
  );
}

function fileRules(field: FileField): string {
  const parts: string[] = [];
  if (field.accept?.length) parts.push(field.accept.map((a) => a.replace(/^application\//, "").replace(/^image\/\*$/, "images").toUpperCase()).join(", "));
  parts.push(`up to ${field.maxSizeMb ?? 10} MB${(field.maxFiles ?? 1) > 1 ? " each" : ""}`);
  if ((field.maxFiles ?? 1) > 1) parts.push(`${field.maxFiles} files at most`);
  return parts.join(" · ");
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
