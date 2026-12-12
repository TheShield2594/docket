"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { checkAnswers, type AnswerError } from "../../engine/check";
import { evaluateForm, type PreparedForm, type RowRef } from "../../engine/evaluate";
import type { FileField, GroupField } from "../../schema/fields";
import type { FormDefinition, Page } from "../../schema/form";
import type { FileRef } from "../../schema/response";
import { indexForm } from "../../schema/structure";
import { solveChallenge, type ChallengeInput } from "../solve";
import { addRow, removeRow, rowsOf, setAnswer, type Answers, type Slot } from "./answers";
import { domId } from "./dom";
import { FieldView, type FieldContext } from "./fields";

/** What the renderer sends when the respondent submits. */
export interface RendererSubmission {
  answers: Answers;
  /** Signed "form shown at" stamp, passed through from the server. */
  stamp: string;
  /** The honeypot's value: empty for people. */
  honeypot: string;
  /** Proof-of-work solution when the form uses one, else null. */
  proof: { challenge: string; salt: string; signature: string; number: number } | null;
}

export type SubmitResult =
  | { ok: true; title: string; message: string }
  | { ok: false; message?: string | undefined; errors?: AnswerError[] | undefined };

export interface FormRendererProps {
  definition: FormDefinition;
  /** Evaluation order from `validateFormDefinition`. */
  order: string[];
  /** Today in the form's time zone, `YYYY-MM-DD`, worked out on the server. */
  today: string;
  initialAnswers?: Answers;
  stamp: string;
  honeypotName: string;
  /** Where to POST a file (multipart: `fieldId`, `file`). Must answer with a FileRef, or `{ error }`. */
  uploadUrl: string;
  /** Where to GET a proof-of-work challenge, when the form uses one. */
  challengeUrl?: string | undefined;
  onSubmit(submission: RendererSubmission): Promise<SubmitResult>;
}

type Mode = "scroll" | "steps";

export function FormRenderer(props: FormRendererProps) {
  const { definition, order, today } = props;
  const prepared: PreparedForm = useMemo(() => ({ definition, index: indexForm(definition), order }), [definition, order]);
  const [answers, setAnswers] = useState<Answers>(props.initialAnswers ?? {});
  const state = useMemo(() => evaluateForm(prepared, answers, { today }), [prepared, answers, today]);

  const pages = definition.pages.filter((p) => state.pages[p.id]?.visible);
  const mode: Mode = definition.pages.length > 1 ? "steps" : "scroll";
  const [step, setStep] = useState(0);
  const current = Math.min(step, pages.length - 1);
  const page = pages[current];

  // Pages checked so far (Continue / Submit pressed). Their errors stay live as people fix them.
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [summaryShown, setSummaryShown] = useState(false);
  const [serverErrors, setServerErrors] = useState<AnswerError[]>([]);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ title: string; message: string } | null>(null);
  const [honeypot, setHoneypot] = useState("");

  const liveErrors = useMemo(
    () => (checked.size ? checkAnswers(prepared, state, answers, { pageIds: [...checked] }) : []),
    [checked, prepared, state, answers],
  );
  const errors = serverErrors.length ? serverErrors : liveErrors;
  const shownErrors = mode === "steps" && page ? errors.filter((e) => e.pageId === page.id) : errors;
  const errorMap = useMemo(() => new Map(shownErrors.map((e) => [e.key, e.message])), [shownErrors]);

  const summaryRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  // Proof of work runs in the background from page load.
  const [proof, setProof] = useState<RendererSubmission["proof"]>(null);
  const [proofFailed, setProofFailed] = useState(false);
  useEffect(() => {
    if (!props.challengeUrl) return;
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(props.challengeUrl!, { signal: ctrl.signal, cache: "no-store" });
        if (!res.ok) throw new Error();
        const solved = await solveChallenge((await res.json()) as ChallengeInput, { signal: ctrl.signal });
        if (solved) setProof(solved);
        else if (!ctrl.signal.aborted) setProofFailed(true);
      } catch {
        if (!ctrl.signal.aborted) setProofFailed(true);
      }
    })();
    return () => ctrl.abort();
  }, [props.challengeUrl]);

  // Move focus to the new page's heading when the step changes (not on first load).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    if (!summaryShown) headingRef.current?.focus();
  }, [current]);

  useEffect(() => {
    if (summaryShown) summaryRef.current?.focus();
  }, [summaryShown, serverErrors]);

  const set = useCallback((slot: Slot, value: unknown) => {
    setAnswers((a) => setAnswer(a, slot, value));
    setServerErrors([]);
    setServerMessage(null);
  }, []);

  const ctx: FieldContext = {
    answers,
    set,
    stateOf(fieldId, at?: RowRef) {
      if (at) return state.rows[at.group]?.[at.rowIndex]?.fields[fieldId] ?? { visible: false, required: false, value: null };
      return state.fields[fieldId] ?? { visible: false, required: false, value: null };
    },
    render: state.render,
    errorFor: (key) => errorMap.get(key),
    addRow(group: GroupField) {
      const before = rowsOf(answers, group.id).length;
      setAnswers((a) => addRow(a, group.id));
      requestAnimationFrame(() => {
        const row = document.getElementById(domId(`${group.id}[${before}]`));
        row?.querySelector<HTMLElement>("input, select, textarea")?.focus();
      });
    },
    removeRow(group: GroupField, rowIndex: number) {
      setAnswers((a) => removeRow(a, group.id, rowIndex));
    },
    async upload(field: FileField, file: File): Promise<FileRef> {
      const max = (field.maxSizeMb ?? 10) * 1024 * 1024;
      if (file.size > max) throw new Error(`"${file.name}" is bigger than ${field.maxSizeMb ?? 10} MB. Choose a smaller file.`);
      const body = new FormData();
      body.set("fieldId", field.id);
      body.set("file", file);
      let res: Response;
      try {
        res = await fetch(props.uploadUrl, { method: "POST", body });
      } catch {
        throw new Error(`"${file.name}" didn't upload. Check your connection and try again.`);
      }
      const json = (await res.json().catch(() => ({}))) as Partial<FileRef> & { error?: string };
      if (!res.ok || !json.fileId) throw new Error(json.error ?? `"${file.name}" didn't upload. Try again.`);
      return json as FileRef;
    },
  };

  // Groups that must have rows start with them, so people see the questions straight away.
  useEffect(() => {
    for (const [id, entry] of prepared.index.fields) {
      if (entry.field.type !== "group" || entry.group) continue;
      const min = Math.max(entry.field.minRows ?? 0, state.fields[id]?.required ? 1 : 0);
      if (state.fields[id]?.visible && rowsOf(answers, id).length < min) {
        setAnswers((a) => {
          let next = a;
          while (rowsOf(next, id).length < min) next = addRow(next, id);
          return next;
        });
      }
    }
  }, [prepared, state, answers]);

  function pageErrors(ids: string[]): AnswerError[] {
    return checkAnswers(prepared, state, answers, { pageIds: ids });
  }

  function next() {
    if (!page) return;
    setChecked((c) => new Set(c).add(page.id));
    if (pageErrors([page.id]).length) {
      setSummaryShown(true);
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    setSummaryShown(false);
    setStep(current + 1);
    window.scrollTo?.(0, 0);
  }

  function back() {
    setSummaryShown(false);
    setStep(Math.max(0, current - 1));
    window.scrollTo?.(0, 0);
  }

  async function submit() {
    const all = pages.map((p) => p.id);
    setChecked(new Set(all));
    const found = pageErrors(all);
    if (found.length) {
      // In steps mode, go back to the first page with a problem.
      if (mode === "steps") {
        const first = pages.findIndex((p) => p.id === found[0]!.pageId);
        if (first >= 0 && first !== current) setStep(first);
      }
      setSummaryShown(true);
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    if (props.challengeUrl && !proof && !proofFailed) {
      setServerMessage("Just a moment: checking this is a real browser. Try again in a second.");
      setSummaryShown(true);
      return;
    }
    setSubmitting(true);
    try {
      const result = await props.onSubmit({ answers, stamp: props.stamp, honeypot, proof });
      if (result.ok) {
        setDone({ title: result.title, message: result.message });
        window.scrollTo?.(0, 0);
        return;
      }
      setServerErrors(result.errors ?? []);
      setServerMessage(result.message ?? null);
      setSummaryShown(true);
      if (mode === "steps" && result.errors?.length) {
        const first = pages.findIndex((p) => p.id === result.errors![0]!.pageId);
        if (first >= 0) setStep(first);
      }
    } catch {
      setServerMessage("Your answers couldn't be sent. Check your connection and try again; nothing you've typed is lost.");
      setSummaryShown(true);
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <div className="dk-confirmation" role="status">
        <h2 className="dk-confirmation__title" tabIndex={-1} ref={(el) => el?.focus()}>
          {done.title}
        </h2>
        <p>{done.message}</p>
      </div>
    );
  }
  if (!page) return null;

  const isLast = mode === "scroll" || current === pages.length - 1;
  const visiblePages: Page[] = mode === "steps" ? [page] : pages;
  const progress = definition.settings.display.progress;

  return (
    <form
      className="dk-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (isLast) void submit();
        else next();
      }}
    >
      {mode === "steps" && progress !== "none" && (
        <p className="dk-progress">
          Step {current + 1} of {pages.length}
          {progress === "bar" && (
            <span className="dk-progress__bar" aria-hidden="true">
              <span style={{ width: `${((current + 1) / pages.length) * 100}%` }} />
            </span>
          )}
        </p>
      )}

      {summaryShown && (shownErrors.length > 0 || serverMessage) && (
        <div className="dk-summary" role="alert" tabIndex={-1} ref={summaryRef} aria-labelledby="dk-summary-title">
          <h2 id="dk-summary-title" className="dk-summary__title">
            {shownErrors.length ? "There is a problem" : "Not sent yet"}
          </h2>
          {serverMessage && <p>{serverMessage}</p>}
          {shownErrors.length > 0 && (
            <ul className="dk-summary__list">
              {shownErrors.map((e) => (
                <li key={e.key + e.code}>
                  <a href={`#${domId(e.key)}`}>
                    {labelFor(e)}: {e.message}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {visiblePages.map((p, pi) => (
        <section key={p.id} className="dk-page" aria-labelledby={`dk-page-${p.id}`}>
          {(p.title || mode === "steps") && (
            <h2 id={`dk-page-${p.id}`} className="dk-page__title" tabIndex={-1} ref={pi === 0 ? headingRef : undefined}>
              {p.title ? state.render(p.title) : `Step ${current + 1}`}
            </h2>
          )}
          {p.sections
            .filter((s) => state.sections[s.id]?.visible)
            .map((s) => (
              <div key={s.id} className="dk-section">
                {s.title && <h3 className="dk-section__title">{state.render(s.title)}</h3>}
                {s.description && <p className="dk-hint">{state.render(s.description)}</p>}
                <div className="dk-grid">
                  {s.fields.map((f) => (
                    <FieldView key={f.id} field={f} ctx={ctx} />
                  ))}
                </div>
              </div>
            ))}
        </section>
      ))}

      <div className="dk-honey" aria-hidden="true">
        <label htmlFor={props.honeypotName}>Leave this empty</label>
        <input id={props.honeypotName} name={props.honeypotName} tabIndex={-1} autoComplete="off" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} />
      </div>

      <div className="dk-actions">
        {mode === "steps" && current > 0 && (
          <button type="button" className="dk-button dk-button--secondary" onClick={back}>
            Back
          </button>
        )}
        <button type="submit" className="dk-button" disabled={submitting}>
          {isLast ? (submitting ? "Sending…" : "Submit") : "Continue"}
        </button>
      </div>
    </form>
  );

  function labelFor(e: AnswerError): string {
    const entry = prepared.index.fields.get(e.fieldId);
    const label = entry && "label" in entry.field && entry.field.label ? entry.field.label : e.fieldId;
    return state.render(label, e.rowIndex !== undefined && entry?.group ? { group: entry.group.id, rowIndex: e.rowIndex } : undefined);
  }
}
