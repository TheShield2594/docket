"use client";

import { useActionState } from "react";
import type { DraftState } from "../../actions";

type Action = (prev: DraftState, data: FormData) => Promise<DraftState>;

const where = (path: (string | number)[]) => path.join(".");

/**
 * TEMPORARY: edits the draft as JSON until the builder (step 8) replaces it.
 * Kept so forms can be made and tested end to end now.
 */
export function DraftEditor({ action, initial }: { action: Action; initial: DraftState }) {
  const [state, formAction, pending] = useActionState(action, initial);
  return (
    <form action={formAction}>
      <input type="hidden" name="draftUpdatedAt" value={state.draftUpdatedAt} />
      <label htmlFor="json" className="note">
        Form definition (JSON). The visual builder replaces this editor in a later step.
      </label>
      <textarea id="json" name="json" rows={24} defaultValue={state.json} key={state.draftUpdatedAt} spellCheck={false} />
      <p>
        <button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save draft"}
        </button>{" "}
        <span role="status" className="note">
          {state.message}
        </span>
      </p>
      {state.errors.length > 0 && (
        <>
          <h3>Problems ({state.errors.length})</h3>
          <ul className="changes">
            {state.errors.map((e, i) => (
              <li key={i} className="blocked">
                {e.message} <span className="issue-path">{where(e.path)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {state.warnings.length > 0 && (
        <>
          <h3>Worth checking ({state.warnings.length})</h3>
          <ul className="changes">
            {state.warnings.map((e, i) => (
              <li key={i} className="warning">
                {e.message} <span className="issue-path">{where(e.path)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </form>
  );
}
