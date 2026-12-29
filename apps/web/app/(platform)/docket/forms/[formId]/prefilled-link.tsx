"use client";

import { useRef, useState, useTransition } from "react";
import { makePrefilledLink, replacePrefillKey, showPrefillKey } from "../../actions";
import { CopyText } from "./copy-text";

export interface LinkQuestion {
  id: string;
  label: string;
  /** What to type, for questions that don't take just any text. */
  hint?: string | undefined;
  locked: boolean;
  /** For questions with one answer from a list. */
  options?: { value: string; label: string }[] | undefined;
}

/** Fills in some of the form's questions, and gives the link that does the same for whoever opens it. */
export function PrefilledLink({ formId, base, questions }: { formId: string; base: string; questions: LinkQuestion[] }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState<{ message: string; refused: string[] } | null>(null);
  const [key, setKey] = useState("");
  const [pending, start] = useTransition();
  /** Counts edits, so that a link still being made when something changes isn't shown for it. */
  const edits = useRef(0);
  const set = (id: string, value: string) => {
    edits.current++;
    setAnswers((a) => ({ ...a, [id]: value }));
    setLink("");
    setProblem(null);
  };
  const locked = questions.some((q) => q.locked);

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const asked = edits.current;
            const made = await makePrefilledLink(formId, answers);
            if (asked !== edits.current) return;
            setLink(made.ok ? `${base.replace(/\/+$/, "")}${made.path}` : "");
            setProblem(made.ok ? null : { message: made.message, refused: made.refused ?? [] });
          });
        }}
      >
        {questions.map((q) => {
          const refused = problem?.refused.includes(q.id);
          const described = [q.hint && `pl-${q.id}-hint`, refused && `pl-${q.id}-no`].filter(Boolean).join(" ") || undefined;
          const common = { id: `pl-${q.id}`, value: answers[q.id] ?? "", "aria-invalid": refused || undefined, "aria-describedby": described };
          return (
            <p key={q.id} className="pl-row">
              <label htmlFor={`pl-${q.id}`}>
                {q.label} {q.locked && <span className="tag">locked</span>}
              </label>
              {q.options ? (
                <select {...common} onChange={(e) => set(q.id, e.target.value)}>
                  <option value="">Leave it out</option>
                  {q.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input {...common} autoComplete="off" onChange={(e) => set(q.id, e.target.value)} />
              )}
              {q.hint && (
                <span className="note" id={`pl-${q.id}-hint`}>
                  {q.hint}
                </span>
              )}
              {refused && (
                <span className="pl-problem" id={`pl-${q.id}-no`}>
                  This question doesn&apos;t accept that answer.
                </span>
              )}
            </p>
          );
        })}
        <button type="submit" disabled={pending}>
          Make the link
        </button>
        <p role="status" className="pl-problem">
          {problem?.message}
        </p>
      </form>
      {link && (
        <div className="pl-made">
          <CopyText label="Prefilled link" text={link} button="Copy the link" rows={4} />
        </div>
      )}
      <p className="note">Whoever has the link can read the answers in it, signed or not, and links end up in logs. Keep anything private out of it.</p>
      {locked && (
        <details className="changes-details">
          <summary>Sign links in another system</summary>
          <p className="note">
            Add <code>?p=answers.signature</code> to the form&apos;s link. The answers are JSON by question ID, in base64url. The signature is the HMAC-SHA256 of that base64url text with this key, also in base64url, without padding.
          </p>
          {key ? <CopyText label="Signing key" text={key} button="Copy the key" rows={2} /> : <button type="button" disabled={pending} onClick={() => start(async () => setKey(await showPrefillKey(formId)))}>Show the key</button>}
          <form action={replacePrefillKey.bind(null, formId)}>
            <p className="note">Anyone with the key can sign links. If it gets out, make a new one: links already signed then stop filling anything in.</p>
            <button type="submit">Make a new key</button>
          </form>
        </details>
      )}
    </>
  );
}
