"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { checkAnswers, type AnswerError } from "../../engine/check";
import { evaluateForm, onlySections, type PreparedForm, type RowRef } from "../../engine/evaluate";
import type { FileField, GroupField } from "../../schema/fields";
import type { FormDefinition, Page } from "../../schema/form";
import type { FileRef } from "../../schema/response";
import { indexForm } from "../../schema/structure";
import { otherTextKey } from "../../schema/ids";
import { solveChallenge, type ChallengeInput } from "../solve";
import { addRow, newRowId, removeRow, rowsOf, setAnswer, type Answers, type Slot } from "./answers";
import { domId } from "./dom";
import { asks, isIn, stepsOf, type Mode, type Step } from "./steps";
import { FieldView, type FieldContext } from "./fields";
import { questionAt, visitTo, type Visit } from "./visit";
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
  | { ok: true; title: string; message: string; reference?: string | undefined; /** A copy is on its way by email. */ emailed?: boolean | undefined; /** Where they can change what they sent (relative is fine), and until when, ISO 8601. */ edit?: { path: string; expiresAt: string } | undefined; /** Someone else has a part to fill in after this one. */ next?: { label: string; token: string; path: string; expiresAt: string } | undefined }
  | { ok: false; message?: string | undefined; errors?: AnswerError[] | undefined };

/** What the renderer sends for "Save and finish later". */
export interface SaveRequest {
  answers: Answers;
  /** The page the respondent was on, to reopen it there. */
  lastPageId: string | null;
  /** The question they were at, when they're asked one at a time. */
  lastFieldId: string | null;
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
  initialFieldId?: string | null | undefined;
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
  /** One of several people fills this in: the sections that are theirs. The rest is only there for logic and words to go by. */
  fills?: readonly string[] | undefined;
  /** Emails the next person the link to their part, on the confirmation. */
  onEmailNext?: ((request: EmailLinkRequest) => Promise<EmailLinkResult>) | undefined;
  /** Called with the answers whenever they change (the builder's logic tester uses this). */
  onAnswersChange?: ((answers: Answers) => void) | undefined;
  /** Offers "Save and finish later" when given. */
  onSave?: ((request: SaveRequest) => Promise<SaveResult>) | undefined;
  /** Where to count how far people get, if they're to be counted, and which version this is. */
  stats?: { url: string; version: number } | undefined;
  /** Offers to email the resume link when given. Left out when the platform sends no mail. */
  onEmailLink?: ((request: EmailLinkRequest) => Promise<EmailLinkResult>) | undefined;
}

export function FormRenderer(props: FormRendererProps) {
  const { definition, order, today } = props;
  const prepared: PreparedForm = useMemo(() => ({ definition, index: indexForm(definition), order }), [definition, order]);
  const [answers, setAnswers] = useState<Answers>(props.initialAnswers ?? {});
  const { fills } = props;
  const state = useMemo(() => {
    const all = evaluateForm(prepared, answers, { today });
    return fills ? onlySections(all, definition, fills) : all;
  }, [prepared, answers, today, fills, definition]);
  /** What's sent: with several people, nothing that was only put here to go by. */
  const mine = () => {
    if (!fills) return answers;
    const others = [...prepared.index.fields.values()].flatMap(({ field, section }) => (fills.includes(section.id) || field.type === "hidden" ? [] : [field.id, otherTextKey(field.id)]));
    return Object.fromEntries(Object.entries(answers).filter(([k]) => !others.includes(k)));
  };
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
  const mode: Mode = definition.settings.display.mode === "one_at_a_time" ? "one" : definition.pages.length > 1 ? "steps" : "scroll";
  const steps = stepsOf(mode, prepared, state, answers);
  // By what it is, as answers can show and hide steps before it. If it's gone itself, whatever took its place.
  const [at, setAt] = useState(() => {
    const byField = props.initialFieldId ? steps.findIndex((s) => s.fields?.some((f) => f.id === props.initialFieldId)) : -1;
    const index = Math.max(0, byField >= 0 ? byField : steps.findIndex((s) => s.page.id === props.initialPageId));
    return { key: steps[index]?.key, index };
  });
  const found = steps.findIndex((s) => s.key === at.key);
  const current = found >= 0 ? found : Math.min(at.index, steps.length - 1);
  const step = steps[current];
  const page = step?.page;

  const visit = useRef<Visit | null>(null);
  const { url: statsUrl, version: statsVersion } = props.stats ?? {};
  useEffect(() => {
    if (!statsUrl || !page) return;
    const v = (visit.current = visitTo(statsUrl, statsVersion!));
    if (!v) return;
    v.open(page.id, props.resumeToken ? pages.slice(0, pages.indexOf(page) + 1).map((p) => p.id) : undefined);
    const leave = () => v.leave();
    const back = (e: PageTransitionEvent) => e.persisted && v.returned();
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", back);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", back);
    };
    // Once. Later pages are counted as they're reached, below.
  }, [statsUrl, statsVersion]);
  useEffect(() => {
    if (page) visit.current?.page(page.id);
  }, [page?.id]);
  const goTo = (index: number) => setAt({ key: steps[index]?.key, index });

  // Steps checked so far (Continue / Submit pressed). Their errors stay live as people fix them.
  const [checked, setChecked] = useState<Set<string>>(new Set());
  /** They tried to send it, so everything wrong is listed, and not just what's on this step. */
  const [listAll, setListAll] = useState(false);
  const [summaryShown, setSummaryShown] = useState(false);
  const [serverErrors, setServerErrors] = useState<AnswerError[]>([]);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ title: string; message: string; reference?: string | undefined; emailed?: boolean | undefined; edit?: { url: string; expiresAt: string } | undefined; next?: { label: string; token: string; url: string; expiresAt: string } | undefined } | null>(null);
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
  /** Files on their way. Sending the answers now would leave them out. */
  const uploads = useRef(0);
  const [honeypot, setHoneypot] = useState("");

  const liveErrors = useMemo(
    () => (checked.size || listAll ? checkAnswers(prepared, state, answers, { sectionIds: fills }).filter((e) => listAll || stepsOf(mode, prepared, state, answers).some((s) => checked.has(s.key) && isIn(s, e))) : []),
    [checked, listAll, mode, prepared, state, answers, fills],
  );
  const errors = serverErrors.length ? serverErrors : liveErrors;
  const shownErrors = (mode === "one" && listAll) || !step ? errors : errors.filter((e) => isIn(step, e));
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
  }, [step?.key]);

  useEffect(() => {
    if (summaryShown) summaryRef.current?.focus();
  }, [summaryShown, serverErrors]);

  const set = useCallback((slot: Slot, value: unknown) => {
    setAnswers((a) => setAnswer(a, slot, value));
    visit.current?.touched(slot.key);
    visit.current?.answered();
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
      const rowId = newRowId();
      setAnswers((a) => addRow(a, group.id, rowId));
      // Its own step, where focus goes to the heading as for any other.
      if (mode === "one") return setAt({ key: `${group.id}#${rowId}`, index: current + 1 });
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
      uploads.current++;
      let res: Response;
      try {
        res = await fetch(props.uploadUrl, { method: "POST", body });
      } catch {
        throw new Error(`"${file.name}" didn't upload. Check your connection and try again.`);
      } finally {
        uploads.current--;
      }
      const json = (await res.json().catch(() => ({}))) as Partial<FileRef> & { error?: string };
      if (!res.ok || !json.fileId) throw new Error(json.error ?? `"${file.name}" didn't upload. Try again.`);
      return json as FileRef;
    },
  };

  // Groups that must have rows start with them, so people see the questions straight away.
  useEffect(() => {
    for (const [id, entry] of prepared.index.fields) {
      if (entry.field.type !== "group" || entry.group || (fills && !fills.includes(entry.section.id))) continue;
      const min = Math.max(entry.field.minRows ?? 0, state.fields[id]?.required ? 1 : 0);
      if (state.fields[id]?.visible && rowsOf(answers, id).length < min) {
        setAnswers((a) => {
          let next = a;
          while (rowsOf(next, id).length < min) next = addRow(next, id);
          return next;
        });
      }
    }
  }, [prepared, state, answers, fills]);

  function next() {
    if (!step) return;
    setListAll(false);
    setChecked((c) => new Set(c).add(step.key));
    if (checkAnswers(prepared, state, answers, { sectionIds: fills }).some((e) => isIn(step, e))) {
      setSummaryShown(true);
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    setSummaryShown(false);
    goTo(current + 1);
    window.scrollTo?.(0, 0);
  }

  function back() {
    setSummaryShown(false);
    goTo(Math.max(0, current - 1));
    window.scrollTo?.(0, 0);
  }

  /** To the first step with this problem in it, unless it's on this one. */
  function goToError(e: AnswerError) {
    const first = steps.findIndex((s) => isIn(s, e));
    if (first >= 0 && !isIn(step!, e)) goTo(first);
  }

  async function submit() {
    setListAll(true);
    const found = checkAnswers(prepared, state, answers, { sectionIds: fills });
    if (found.length) {
      goToError(found[0]!);
      setSummaryShown(true);
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    if (props.challengeUrl && !proof && !proofFailed) {
      setServerMessage("Just a moment: checking this is a real browser. Try again in a second.");
      setSummaryShown(true);
      return;
    }
    if (uploads.current) {
      setServerMessage(`A file is still uploading. Wait until its name is listed, then ${props.editing ? "save" : "send"} your answers.`);
      setSummaryShown(true);
      return;
    }
    setSubmitting(true);
    try {
      const result = await props.onSubmit({ answers: mine(), stamp: props.stamp, honeypot, proof, resumeToken: token, ...origins() });
      if (result.ok) {
        visit.current?.sent();
        visit.current = null;
        setDone({ title: result.title, message: result.message, reference: result.reference, emailed: result.emailed, edit: result.edit && { url: new URL(result.edit.path, window.location.href).toString(), expiresAt: result.edit.expiresAt }, next: result.next && { ...result.next, url: new URL(result.next.path, window.location.href).toString() } });
        window.scrollTo?.(0, 0);
        return;
      }
      setServerErrors(result.errors ?? []);
      setServerMessage(result.message ?? null);
      setSummaryShown(true);
      if (result.errors?.length) goToError(result.errors[0]!);
    } catch {
      setServerMessage("Your answers couldn't be sent. Check your connection and try again; nothing you've typed is lost.");
      setSummaryShown(true);
    } finally {
      setSubmitting(false);
    }
  }

  async function saveForLater() {
    if (!props.onSave || !page) return;
    if (uploads.current) {
      setSaved(null);
      setSaveProblem("A file is still uploading. Wait until its name is listed, then save again.");
      setSaves((n) => n + 1);
      return;
    }
    setSaving(true);
    setSaveProblem(null);
    try {
      const result = await props.onSave({ answers: mine(), lastPageId: page.id, lastFieldId: (mode === "one" && step?.fields?.at(-1)?.id) || null, token, stamp: props.stamp, honeypot, ...origins() });
      if (result.ok) {
        setToken(result.token);
        visit.current?.saved();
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
        {done.next && (
          <section className="dk-saved dk-noprint" aria-labelledby="dk-next-title">
            <h2 id="dk-next-title" className="dk-saved__title">
              Next: {done.next.label}
            </h2>
            <PrivateLink url={done.next.url} label={`Private link for ${done.next.label}`}>
              There&apos;s another part, for someone else to fill in. Send them this link. It works until <Until at={done.next.expiresAt} timeZone={definition.settings.timezone} />. Anyone with it can fill in that part, so only send it to them.
            </PrivateLink>
            {props.onEmailNext && <EmailLink send={(email) => props.onEmailNext!({ email, token: done.next!.token, stamp: props.stamp, honeypot })} label="Email it to them" hint="Kept with your answers, so that whoever runs this form can see who was asked." />}
            <p className="dk-hint">Whoever runs this form can also send it to them.</p>
          </section>
        )}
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

  const isLast = current === steps.length - 1;
  const visiblePages: Page[] = mode === "scroll" ? pages : [page];
  const progress = definition.settings.display.progress;

  return (
    <form
      className="dk-form"
      // Sent before the script has loaded, answers mustn't end up in the address.
      method="post"
      noValidate
      onFocus={(e) => {
        const id = visit.current && questionAt(e.target, definition);
        if (id) visit.current!.touched(id);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (isLast) void submit();
        else next();
      }}
      // As in the other boxes, where the browser does it. Not while an input method is choosing a character.
      onKeyDown={(e) => {
        if (mode !== "one" || e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || !(e.target instanceof HTMLTextAreaElement)) return;
        e.preventDefault();
        e.currentTarget.requestSubmit();
      }}
    >
      {props.notice}

      {mode === "steps" && progress !== "none" && (
        <p className="dk-progress">
          Step {current + 1} of {steps.length}
          {progress === "bar" && <Bar done={(current + 1) / steps.length} />}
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
                  <a
                    href={`#${domId(e.key)}`}
                    onClick={(click) => {
                      if (isIn(step, e)) return;
                      click.preventDefault();
                      goToError(e);
                      // Once it's on screen, and after its heading has had focus.
                      requestAnimationFrame(() => document.getElementById(domId(e.key))?.focus());
                    }}
                  >
                    {labelFor(e)}: {e.message}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {mode === "one" && <OneStep step={step} steps={steps} current={current} progress={progress} ctx={ctx} headingRef={headingRef} />}
      {mode !== "one" && visiblePages.map((p, pi) => (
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
        {current > 0 && (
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

const Bar = ({ done }: { done: number }) => (
  <span className="dk-progress__bar" aria-hidden="true">
    <span style={{ width: `${done * 100}%` }} />
  </span>
);

/** One question on a screen of its own. Focus goes to its heading, which says how far they've got. */
function OneStep({ step, steps, current, progress, ctx, headingRef }: { step: Step; steps: Step[]; current: number; progress: "steps" | "bar" | "none"; ctx: FieldContext; headingRef: Ref<HTMLHeadingElement> }) {
  const questions = steps.filter(asks);
  const number = questions.indexOf(step) + 1;
  const { page, section, fields = [], row } = step;
  const long = fields.some((f) => f.type === "long_text" || (f.type === "group" && f.fields.some((c) => c.type === "long_text")));
  return (
    <section className="dk-one" aria-labelledby="dk-one-title">
      <h2 id="dk-one-title" className="dk-one__title" tabIndex={-1} ref={headingRef}>
        {!number ? "Before you go on" : progress === "none" ? `Question ${number}` : `Question ${number} of ${questions.length}`}
        {page.title && <span className="dk-one__page">{ctx.render(page.title)}</span>}
      </h2>
      {progress === "bar" && <Bar done={(current + 1) / steps.length} />}
      {step.opens && (section?.title || section?.description) && (
        <div className="dk-one__section">
          {section.title && <h3 className="dk-section__title">{ctx.render(section.title)}</h3>}
          {section.description && <p className="dk-hint">{ctx.render(section.description)}</p>}
        </div>
      )}
      <div className="dk-grid">
        {fields.map((f) => (
          <FieldView key={f.id} field={f} ctx={ctx} onlyRow={f.id === row?.group ? row.rowIndex : undefined} />
        ))}
      </div>
      {long && <p className="dk-hint">Press Shift and Enter for a new line. Enter alone goes on.</p>}
    </section>
  );
}

/** In the form's time zone, so it matches the date the link's own page shows. */
const Until = ({ at, timeZone }: { at: string; timeZone?: string | undefined }) => <strong>{new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: timeZone ?? "UTC" }).format(new Date(at))}</strong>;

/** What a private link is for, and the link, with a copy button. */
function PrivateLink({ url, label = "Your private link", children }: { url: string; label?: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p>{children}</p>
      <div className="dk-saved__link">
        <label htmlFor="dk-resume-link" className="dk-label dk-label--small">
          {label}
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
function EmailLink({ send, label = "Email me this link (optional)", hint = "Only used to send this link. The address isn't kept." }: { send(email: string): Promise<EmailLinkResult>; label?: string; hint?: string }) {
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
        {label}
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
        {hint}
      </p>
      <p id="dk-email-link-said" role="status" className={said && !said.ok ? "dk-error-text" : undefined}>
        {said?.text}
      </p>
    </div>
  );
}
