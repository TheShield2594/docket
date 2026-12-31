"use client";

import Link from "@/components/link";
import {
  assignableIds,
  chooseTargets,
  closeIntent,
  isInteractiveTarget,
  stepActive,
  toggleSelected,
  triageAction,
} from "@/lib/triage";
import { pendingShortcutPrefix, shortcutsEnabled } from "@/lib/shortcuts";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { assignSelected, assignSelectedToMe, closeSelected, moveSelected, reopenSelected, type BulkResult } from "./actions";
import { standing } from "./labels";

export interface TriageRow {
  id: string;
  reference: string;
  formTitle: string;
  status: string;
  firstStage: string | null;
  outcome: string | null;
  closed: boolean;
  assigneeId: string | null;
  assigneeName: string | null;
  summary: string;
  overLimit: boolean;
  submittedAt: string;
  submittedLabel: string;
  waiting: { text: string; over: string | null } | null;
}

type SortBy = "submitted" | "waiting" | "respondent";
interface Sort {
  by: SortBy;
  dir: "asc" | "desc";
  href: Record<SortBy, string>;
}

/** A column heading that sorts by its column. */
function SortHeader({ by, sort, children }: { by: SortBy; sort: Sort; children: string }) {
  const router = useRouter();
  const on = sort.by === by;
  return (
    <th scope="col" aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
      <button type="button" className="ib-sort" onClick={() => router.push(sort.href[by])}>
        {children}
        <span aria-hidden="true">{on ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}

const INBOX_KEYS: readonly [string, string][] = [
  ["j / k", "Next or previous response"],
  ["o / Enter", "Open the response"],
  ["x", "Select or unselect the response"],
  ["e", "Close, or reopen closed responses"],
  ["a", "Assign the response to you"],
  ["Esc", "Clear the selection"],
  ["?", "Show this list"],
];

export function TriageTable({
  rows,
  showForm,
  canEdit,
  currentUserId,
  members,
  stages,
  sort,
}: {
  rows: TriageRow[];
  members: { id: string; name: string }[];
  stages: { id: string; label: string }[];
  sort: Sort;
  showForm: boolean;
  canEdit: boolean;
  currentUserId: string;
}) {
  const router = useRouter();
  const help = useRef<HTMLDialogElement>(null);
  const links = useRef<Array<HTMLAnchorElement | null>>([]);
  const [active, setActive] = useState(rows.length ? 0 : -1);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [failed, setFailed] = useState<NonNullable<BulkResult["failed"]>>([]);
  const [pending, start] = useTransition();

  useEffect(() => {
    const ids = new Set(rows.map((row) => row.id));
    setSelected((previous) => {
      const next = previous.filter((id) => ids.has(id));
      return next.length === previous.length ? previous : next;
    });
    setActive((previous) => (rows.length === 0 ? -1 : Math.min(Math.max(0, previous), rows.length - 1)));
  }, [rows]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const activeIndex = active >= 0 && active < rows.length ? active : rows.length ? 0 : -1;
  const targetRows = useMemo(() => chooseTargets(rows, activeIndex >= 0 ? rows[activeIndex]!.id : null, selected), [rows, activeIndex, selected]);
  const close = useMemo(() => closeIntent(targetRows), [targetRows]);
  const assignIds = useMemo(() => (canEdit ? assignableIds(targetRows, currentUserId) : []), [canEdit, targetRows, currentUserId]);

  const closeRef = useRef(close);
  closeRef.current = close;
  const targetsRef = useRef(targetRows);
  targetsRef.current = targetRows;

  /** Does something to these responses. Those it couldn't be done to are listed, and stay selected. */
  const run = useCallback(
    (ids: string[], action: (ids: string[]) => Promise<BulkResult>) => {
      if (!canEdit || !ids.length) return;
      setMessage(undefined);
      setError(undefined);
      setFailed([]);
      start(async () => {
        try {
          const result = await action(ids);
          setError(result.error);
          setMessage(result.notice);
          setFailed(result.failed ?? []);
          const left = new Set((result.failed ?? []).map((f) => f.id));
          if (!result.error) setSelected((previous) => previous.filter((id) => !ids.includes(id) || left.has(id)));
        } catch {
          setError("Couldn't reach the server. Check your connection and try again.");
        }
      });
    },
    [canEdit, start],
  );

  const runClose = useCallback(() => {
    const intent = closeRef.current;
    if (intent) run(intent.ids, intent.action === "close" ? closeSelected : reopenSelected);
  }, [run]);

  const runAssign = useCallback(() => {
    if (!canEdit) return;
    const ids = assignableIds(targetsRef.current, currentUserId);
    if (ids.length) run(ids, assignSelectedToMe);
    else setMessage("Those are already assigned to you.");
  }, [canEdit, currentUserId, run]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest("input, textarea, select, [contenteditable=true], [role=textbox], .cm-editor, .cm-content, .bd")
      )
        return;
      if (document.querySelector("dialog[open]")) return;
      if (pendingShortcutPrefix()) return;
      if (e.key === "Enter" && isInteractiveTarget(target)) return;
      const action = triageAction(e.key, {
        canEdit,
        hasRows: rows.length > 0,
        hasSelection: selected.length > 0,
        keysOn: shortcutsEnabled(),
      });
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();

      if (action === "next" || action === "prev") {
        const next = stepActive(active, rows.length, action);
        if (next < 0) return;
        setActive(next);
        const link = links.current[next];
        link?.focus({ preventScroll: true });
        link?.closest("tr")?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (action === "open") {
        const row = rows[activeIndex];
        if (row) router.push(`/docket/responses/${row.id}`);
        return;
      }
      if (action === "toggle") {
        const row = rows[activeIndex];
        if (row) setSelected((previous) => toggleSelected(previous, row.id));
        return;
      }
      if (action === "help") {
        help.current?.showModal();
        return;
      }
      if (action === "clear") {
        setSelected([]);
        return;
      }
      if (action === "close") {
        runClose();
        return;
      }
      if (action === "assign") {
        runAssign();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [active, activeIndex, canEdit, rows, runAssign, runClose, router, selected.length]);

  return (
    <>
      <div className="ib-triage" role="region" aria-label="Response triage">
        <span className="ib-triage__keys">
          <kbd>j</kbd>/<kbd>k</kbd> move · <kbd>o</kbd> open · <kbd>x</kbd> select{canEdit ? <> · <kbd>e</kbd> close · <kbd>a</kbd> assign</> : null} ·{" "}
          <kbd>?</kbd> keys
        </span>
        <button type="button" className="quiet ib-triage__help" onClick={() => help.current?.showModal()}>
          Shortcuts
        </button>
        {canEdit && selected.length > 0 && (
          <div className="ib-triage__selection" role="group" aria-label="Selected responses">
            <span className="note">
              <strong>{selected.length}</strong> selected
            </span>
            {close && (
              <button type="button" disabled={pending} onClick={runClose}>
                {close.action === "close" ? `Close ${close.ids.length}` : `Reopen ${close.ids.length}`}
              </button>
            )}
            {assignIds.length > 0 && (
              <button type="button" disabled={pending} onClick={runAssign}>
                Assign {assignIds.length} to me
              </button>
            )}
            <BulkSelect label="Assign to" options={[...members, { id: "", name: "Nobody" }]} disabled={pending} onChoose={(id) => run(selected, (ids) => assignSelected(ids, id))} />
            <BulkSelect label="Move to" options={stages.map((x) => ({ id: x.id, name: x.label }))} disabled={pending} onChoose={(id) => run(selected, (ids) => moveSelected(ids, id))} />
            <button type="button" className="quiet" disabled={pending} onClick={() => setSelected([])}>
              Clear
            </button>
          </div>
        )}
      </div>
      {message && (
        <p className="flash" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="flash flash--error" role="alert">
          {error}
        </p>
      )}

      {failed.length > 0 && (
        <div className="flash flash--error" role="alert">
          <p>
            {failed.length === 1 ? "1 response wasn't changed:" : `${failed.length} responses weren't changed:`}
          </p>
          <ul>
            {failed.map((f) => (
              <li key={f.id}>
                <strong>{f.reference}</strong> {f.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <table className="ib-table">
        <caption className="sr-only">
          {rows.length} {rows.length === 1 ? "response" : "responses"}
        </caption>
        <thead>
          <tr>
            {canEdit && <th scope="col" className="ib-select"><span className="sr-only">Select</span></th>}
            <th scope="col">Where it stands</th>
            <SortHeader by="respondent" sort={sort}>Respondent</SortHeader>
            <th scope="col">Reference</th>
            {showForm && <th scope="col">Form</th>}
            <th scope="col">Assigned to</th>
            <SortHeader by="waiting" sort={sort}>Waiting</SortHeader>
            <SortHeader by="submitted" sort={sort}>Submitted</SortHeader>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, index) => {
            const s = standing(r);
            const activeRow = index === activeIndex;
            const classes = [selectedSet.has(r.id) ? "is-selected" : "", activeRow ? "is-active" : ""].filter(Boolean).join(" ");
            return (
              <tr key={r.id} className={classes || undefined} data-active={activeRow ? "true" : undefined} data-selected={selectedSet.has(r.id) ? "true" : undefined}>
                {canEdit && (
                  <td className="ib-select">
                    <input
                      type="checkbox"
                      checked={selectedSet.has(r.id)}
                      aria-label={`Select response ${r.reference}`}
                      onChange={(e) => {
                        setActive(index);
                        setSelected((previous) => toggleSelected(previous, r.id, e.target.checked));
                      }}
                    />
                  </td>
                )}
                <td className="ib-standing-cell">
                  <span className="ib-standing">
                    <span className={`ib-shape ib-shape--${s.shape}`} aria-hidden="true" />
                    {s.text}
                    {r.overLimit && <span className="ib-tag">over limit</span>}
                  </span>
                </td>
                <td className="ib-who">
                  <Link
                    href={`/docket/responses/${r.id}`}
                    className="ib-open"
                    ref={(el) => {
                      links.current[index] = el;
                    }}
                    onFocus={() => setActive(index)}
                  >
                    {r.summary || "No name given"}
                  </Link>
                </td>
                <td className="tag">{r.reference}</td>
                {showForm && <td className="ib-form">{r.formTitle}</td>}
                <td className={r.assigneeName ? undefined : "ib-none"}>{r.assigneeName ?? "Nobody"}</td>
                <td className="ib-waiting">
                  {r.waiting ? (
                    <>
                      <span className="ib-small">Waiting </span>
                      {r.waiting.text}
                      {r.waiting.over && (
                        <span className="ib-over">
                          <span aria-hidden="true">⚑</span> {r.waiting.over}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="ib-none">
                      <span aria-hidden="true">–</span>
                      <span className="sr-only">Not waiting</span>
                    </span>
                  )}
                </td>
                <td>
                  <time dateTime={r.submittedAt}>{r.submittedLabel}</time>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <dialog ref={help} className="ib-help" aria-labelledby="ib-help-title" onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}>
        <h2 id="ib-help-title">Response shortcuts</h2>
        <dl>
          {INBOX_KEYS.map(([keys, what]) => (
            <div key={keys}>
              <dt>
                <kbd>{keys}</kbd>
              </dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
        <p className="note">These work while this list is on screen and you aren&apos;t typing in a field.</p>
        <form method="dialog">
          <button>Close</button>
        </form>
      </dialog>
    </>
  );
}

/** Does something to the selected responses with what's chosen, then goes back to asking. A button confirms it, as arrow keys choose as they go. */
function BulkSelect({ label, options, disabled, onChoose }: { label: string; options: { id: string; name: string }[]; disabled: boolean; onChoose: (id: string) => void }) {
  const [chosen, setChosen] = useState<string>();
  return (
    <span className="ib-bulk">
      <select aria-label={label} value={chosen === undefined ? "?" : `=${chosen}`} disabled={disabled} onChange={(e) => setChosen(e.target.value === "?" ? undefined : e.target.value.slice(1))}>
        <option value="?">{label}…</option>
        {options.map((o) => (
          <option key={o.id} value={`=${o.id}`}>
            {o.name}
          </option>
        ))}
      </select>
      {chosen !== undefined && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            onChoose(chosen);
            setChosen(undefined);
          }}
        >
          {label.split(" ")[0]}
        </button>
      )}
    </span>
  );
}
