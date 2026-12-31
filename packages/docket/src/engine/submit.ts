import { checkAnswers, type AnswerError } from "./check";
import { evaluateForm, type FormState, type PreparedForm } from "./evaluate";

export interface Submission {
  ok: boolean;
  /** What to store: visible answers and server-calculated values only. */
  data: FormState["data"];
  errors: AnswerError[];
  state: FormState;
}

/**
 * The server's single entry point for a submit (or a page's "Continue" with `pageIds`).
 * Re-runs all logic on the exact form version and checks every visible answer; the
 * browser's own checks are only there for quick feedback.
 */
export function processSubmission(form: PreparedForm, answers: unknown, options: { today: string; pageIds?: readonly string[]; sectionIds?: readonly string[] | undefined }): Submission {
  const state = evaluateForm(form, answers, { today: options.today });
  const errors = checkAnswers(form, state, answers, { ...(options.pageIds ? { pageIds: options.pageIds } : {}), sectionIds: options.sectionIds });
  return { ok: errors.length === 0, data: state.data, errors, state };
}
