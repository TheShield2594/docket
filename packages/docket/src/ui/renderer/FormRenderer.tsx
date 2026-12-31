"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { AnswerList } from "./receipt";

/** What the renderer sends when the respondent submits. */
export interface RendererSubmission {
  answers: Answers;
  /** Signed "form shown at" stamp, passed through from the server. */
  stamp: string;
  /** The honeypot's value: empty for people. */
  honeypot: string;
  /** Proof-of-work solution when the form uses one, else null. */
  proof: { challenge: string; salt: string; signature: string; number: number } | null;
  /** The link's signed answers, as they came. The server checks them again. */
  signed: string | null;
  /** Prefilled questions still answered as they were. */
  prefilled: string[];
  /** Set when this attempt was saved earlier, so the saved response is the one submitted. */
  resumeToken: string | null;
}

export type SubmitResult =
  | { ok: true; title: string; message: string; reference?: string | undefined; /** A copy is on its way by email. */ emailed?: boolean | undefined; /** Where they can change what they sent (relative is fine), and until when, ISO 8601. */ edit?: { path: string; expiresAt: string } | undefined }
  | { ok: false; message?: string | undefined; errors?: AnswerError[] | undefined };

/** What the renderer sends for "Save and finish later". */
export interface SaveRequest {
  answers: Answers;
  /** The page the respondent was on, to reopen it there. */
  lastPageId: string | null;
  /** From an earlier save of this attempt; null the first time. */
  token: string | null;
  signed: string | null;
  prefilled: string[];
  stamp: string;
  honeypot: string;
}

export type SaveResult =
  /** `path` is the private resume link (relative is fine); `expiresAt` is ISO 8601. */
  | { ok: true; token: string; path: string; expiresAt: string }
  | { ok: false; message: string };

/** What the renderer sends for "Email me this link". */
export interface EmailLinkRequest {
  email: string;
  /** The link's token, from saving. */
  token: string;
  stamp: string;
  honeypot: string;
}
export type EmailLinkResult = { ok: true } | { ok: false; message: string };

export interface FormRendererProps {
  definition: FormDefinition;
  /** Evaluation order from `validateFormDefinition`. */
  order: string[];
  /** Today in the form's time zone, `YYYY-MM-DD`, worked out on the server. */
  today: string;
  initialAnswers?: Answers;
  /** Which of the initial answers the respondent didn't give, and the signed part of their link if it had one. */
  prefill?: { fields: string[]; signed?: string | null | undefined; /** Query parameters to take out of the address bar. */ params?: string[] | undefined } | undefined;
  /** Reopen on this page (a resumed attempt). */
  initialPageId?: string | null | undefined;
  /** The token of a resumed attempt. */
  resumeToken?: string | null | undefined;
  stamp: string;
  honeypotName: string;
  /**
   * Where to POST a file (multipart: `fieldId`, `file`). Must answer with a FileRef, or `{ error }`.
   * Empty in the builder's preview: files are then only listed, never sent.
   */
  uploadUrl: string;
  /** Where to GET a proof-of-work challenge, when the form uses one. */
  challengeUrl?: string | undefined;
  onSubmit(submission: RendererSubmission): Promise<SubmitResult>;
  /** They're changing answers they've already sent. */
  editing?: boolean | undefined;
  /** Shown above the form while it's being filled in (not on the confirmation), e.g. "Welcome back". */
  notice?: ReactNode;
  /** Called with the answers whenever they change (the builder's logic tester uses this). */
  onAnswersChange?: ((answers: Answers) => void) | undefined;
  /** Offers "Save and finish later" when given. */
  onSave?: ((request: SaveRequest) => Promise<SaveResult>) | undefined;
  /** Offers to email the resume link when given. Left out when the platform sends no mail. */
  onEmailLink?: ((request: EmailLinkRequest) => Promise<EmailLinkResult>) | undefined;
}

type Mode = "scroll" | "steps";

export function FormRenderer(props: FormRendererProps) {
  const { definition, order, today } = props;
  const prepared: PreparedForm = useMemo(() => ({ definition, index: indexForm(definition), order }), [definition, order]);
  const [answers, setAnswers] = useState<Answers>(props.initialAnswers ?? {});
  const state = useMemo(() => evaluateForm(prepared, answers, { today }), [prepared, answers, today]);
  /** As they were when the form opened, to tell which are still as they were filled in. */
  const [initial] = useState<Answers>(props.initialAnswers ?? {});
  const origins = () => ({
    signed: props.prefill?.signed ?? null,
    prefilled: (props.prefill?.fields ?? []).filter((id) => JSON.stringify(answers[id]) === JSON.stringify(initial[id])),
  });
  // Off the address bar, so they aren't in the history, a bookmark or a screenshot. A moment later, as
  // a router that keeps the address only starts watching for changes once the page is up.
  const drop = props.prefill?.params?.join("&");
  useEffect(() => {
    if (!drop) return;
    const timer = setTimeout(() => {
      const url = new URL(window.location.href);
      const names = drop.split("&").filter((name) => url.searchParams.has(name));
      if (!names.length) return;
      for (const name of names) url.searchParams.delete(name);
      window.history.replaceState(null, "", url);
    });
    return () => clearTimeout(timer);
  }, [drop]);
  const { onAnswersChange } = props;
  useEffect(() => onAnswersChange?.(answers), [answers, onAnswersChange]);

  const pages = definition.pages.filter((p) => state.pages[p.id]?.visible);
  const mode: Mode = definition.pages.length > 1 ? "steps" : "scroll";
  const [step, setStep] = useState(() => Math.max(0, pages.findIndex((p) => p.id === props.initialPageId)));
  const current = Math.min(step, pages.length - 1);
  const page = pages[current];

  // Pages checked so far (Continue / Submit pressed). Their errors stay live as people fix them.
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [summaryShown, setSummaryShown] = useState(false);
  const [serverErrors, setServerErrors] = useState<AnswerError[]>([]);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ title: string; message: string; reference?: string | undefined; emailed?: boolean | undefined; edit?: { url: string; expiresAt: string } | undefined } | null>(null);
  const [token, setToken] = useState<string | null>(props.resumeToken ?? null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ url: string; expiresAt: string } | null>(null);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const savedRef = useRef<HTMLDivElement>(null);
  /** How many times saving was tried. Each time, focus goes to how it went. */
  const [saves, setSaves] = useState(0);
  // As it appears, and not a moment later, when someone may be typing in it already.
  useLayoutEffect(() => {
    if (saves) savedRef.current?.focus();
  }, [saves]);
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
    preview: !props.uploadUrl,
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
      if (!props.uploadUrl) return { fileId: `preview_${Math.random().toString(36).slice(2, 10)}`, name: file.name, size: file.size, mimeType: file.type || "application/octet-stream" };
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
      const result = await props.onSubmit({ answers, stamp: props.stamp, honeypot, proof, resumeToken: token, ...origins() });
      if (result.ok) {
        setDone({ title: result.title, message: result.message, reference: result.reference, emailed: result.emailed, edit: result.edit && { url: new URL(result.edit.path, window.location.href).toString(), expiresAt: result.edit.expiresAt } });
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

  async function saveForLater() {
    if (!props.onSave || !page) return;
    setSaving(true);
    setSaveProblem(null);
    try {
      const result = await props.onSave({ answers, lastPageId: page.id, token, stamp: props.stamp, honeypot, ...origins() });
      if (result.ok) {
        setToken(result.token);
        setSaved({ url: new URL(result.path, window.location.href).toString(), expiresAt: result.expiresAt });
      } else {
        setSaved(null);
        setSaveProblem(result.message);
      }
    } catch {
      setSaved(null);
      setSaveProblem("Your answers couldn't be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
      setSaves((n) => n + 1);
    }
  }

  if (done) {
    const receipt = definition.settings.receipt;
    return (
      <div className="dk-done">
        <div className="dk-confirmation" role="status">
          <h2 className="dk-confirmation__title" tabIndex={-1} ref={(el) => el?.focus()}>
            {done.title}
          </h2>
          <p>{done.message}</p>
          {done.reference && (
            <p className="dk-reference">
              Your reference is <strong>{done.reference}</strong>. Quote it if you get in touch about this.
            </p>
          )}
          {done.emailed && <p className="dk-reference">A copy is on its way to the email address you gave.</p>}
        </div>
        {done.edit && (
          <section className="dk-saved dk-noprint" aria-labelledby="dk-edit-title">
            <h2 id="dk-edit-title" className="dk-saved__title">
              If you need to change something
            </h2>
            <PrivateLink url={done.edit.url}>Use this link to change your answers. It stops working once someone starts dealing with them, and on <Until at={done.edit.expiresAt} timeZone={definition.settings.timezone} /> at the latest. Anyone with the link can see and change your answers, so keep it private.</PrivateLink>
          </section>
        )}
        {receipt.enabled && (
          <section className="dk-copy" aria-labelledby="dk-copy-title">
            <div className="dk-copy__header">
              <h2 id="dk-copy-title" className="dk-copy__title">
                {receipt.includeAnswers ? "Your answers" : "Keep a copy"}
              </h2>
              <button type="button" className="dk-button dk-button--secondary dk-noprint" onClick={() => window.print()}>
                Print or save as PDF
              </button>
            </div>
            {receipt.includeAnswers ? <AnswerList prepared={prepared} state={state} /> : <p>Print this page or save it as a PDF to keep your reference.</p>}
          </section>
        )}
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
      // Sent before the script has loaded, answers mustn't end up in the address.
      method="post"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (isLast) void submit();
        else next();
      }}
    >
      {props.notice}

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

      {(saved || saveProblem) && (
        <div className={saved ? "dk-saved" : "dk-summary"} role={saved ? "status" : "alert"} tabIndex={-1} ref={savedRef} aria-labelledby="dk-saved-title">
          <h2 id="dk-saved-title" className={saved ? "dk-saved__title" : "dk-summary__title"}>
            {saved ? "Your answers are saved" : "Not saved"}
          </h2>
          {saved ? (
            <>
              <PrivateLink url={saved.url}>Use this link to come back and finish by <Until at={saved.expiresAt} timeZone={definition.settings.timezone} />. Anyone with the link can see and change your answers, so keep it private.</PrivateLink>
              {props.onEmailLink && token && <EmailLink send={(email) => props.onEmailLink!({ email, token, stamp: props.stamp, honeypot })} />}
              <p className="dk-hint">You can carry on now, or close this page and use the link later.</p>
            </>
          ) : <p>{saveProblem}</p>}
        </div>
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
          {isLast ? (submitting ? (props.editing ? "Saving…" : "Sending…") : props.editing ? "Save changes" : "Submit") : "Continue"}
        </button>
        {props.onSave && (
          <button type="button" className="dk-button dk-button--link" onClick={() => void saveForLater()} disabled={saving || submitting}>
            {saving ? "Saving…" : "Save and finish later"}
          </button>
        )}
      </div>
    </form>
  );

  function labelFor(e: AnswerError): string {
    const entry = prepared.index.fields.get(e.fieldId);
    const label = entry && "label" in entry.field && entry.field.label ? entry.field.label : e.fieldId;
    return state.render(label, e.rowIndex !== undefined && entry?.group ? { group: entry.group.id, rowIndex: e.rowIndex } : undefined);
  }
}

/** In the form's time zone, so it matches the date the link's own page shows. */
const Until = ({ at, timeZone }: { at: string; timeZone?: string | undefined }) => <strong>{new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: timeZone ?? "UTC" }).format(new Date(at))}</strong>;

/** What a private link is for, and the link, with a copy button. */
function PrivateLink({ url, children }: { url: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p>{children}</p>
      <div className="dk-saved__link">
        <label htmlFor="dk-resume-link" className="dk-label dk-label--small">
          Your private link
        </label>
        <div className="dk-saved__row">
          <input id="dk-resume-link" className="dk-input" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          <button
            type="button"
            className="dk-button dk-button--secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      </div>
    </>
  );
}

/** Sends the link to an address, which is used for that and not kept. Not a form of its own: this is inside one. */
function EmailLink({ send }: { send(email: string): Promise<EmailLinkResult> }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  async function go() {
    if (busy) return;
    if (!email.trim()) return setSaid({ ok: false, text: "Enter the email address to send it to." });
    setBusy(true);
    setSaid(null);
    const result = await send(email.trim()).catch((): EmailLinkResult => ({ ok: false, message: "The link couldn't be sent. Copy it instead, or try again." }));
    setBusy(false);
    setSaid(result.ok ? { ok: true, text: `Sent to ${email.trim()}.` } : { ok: false, text: result.message });
    if (result.ok) setEmail("");
  }
  return (
    <div className="dk-saved__link">
      <label htmlFor="dk-email-link" className="dk-label dk-label--small">
        Email me this link (optional)
      </label>
      <div className="dk-saved__row">
        <input
          id="dk-email-link"
          className="dk-input dk-saved__email"
          type="email"
          autoComplete="email"
          value={email}
          aria-describedby="dk-email-link-hint dk-email-link-said"
          aria-invalid={said?.ok === false || undefined}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => {
            // Enter would otherwise submit the whole form.
            if (e.key !== "Enter") return;
            e.preventDefault();
            void go();
          }}
        />
        <button type="button" className="dk-button dk-button--secondary" disabled={busy} onClick={() => void go()}>
          {busy ? "Sending…" : "Email link"}
        </button>
      </div>
      <p id="dk-email-link-hint" className="dk-hint">
        Only used to send this link. The address isn&apos;t kept.
      </p>
      <p id="dk-email-link-said" role="status" className={said && !said.ok ? "dk-error-text" : undefined}>
        {said?.text}
      </p>
    </div>
  );
}
