"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { evaluateForm, type PreparedForm } from "../../engine/evaluate";
import { formDefinitionSchema, type FormDefinition, type Section } from "../../schema/form";
import type { Issue } from "../../schema/structure";
import { validateFormDefinition } from "../../validate";
import { FormHeader } from "../renderer/FormHeader";
import { FormRenderer } from "../renderer/FormRenderer";
import type { Answers } from "../renderer/answers";
import { themeStyle, todayIn } from "../renderer/theme";
import { canRedo, canUndo, record, redo, startHistory, undo, type History } from "./history";
import { Inspector, type IssueIndex } from "./Inspector";
import { Outline, ownerOf, type Selection } from "./Outline";
import { insertSection, type Inserted } from "./blocks";
import * as ops from "./ops";
import { LogicTester, SettingsPanel, ThemePanel } from "./Panels";

export type SaveDraftResult =
  | { ok: true; draftUpdatedAt: string; errors: Issue[]; warnings: Issue[] }
  | { ok: false; message: string; errors?: Issue[] | undefined };

export interface SavedBlock {
  id: string;
  name: string;
  description: string;
  section: Section;
}

export interface BuilderProps {
  initial: FormDefinition;
  /** The draft's `draftUpdatedAt` when loaded; saving refuses to overwrite someone else's newer save. */
  draftUpdatedAt: string;
  /** Field IDs used by published versions: their IDs are locked. */
  publishedIds: readonly string[];
  onSave(definition: FormDefinition, draftUpdatedAt: string): Promise<SaveDraftResult>;
  /** The platform can send mail, so options that need it are shown. */
  canEmail?: boolean | undefined;
  /** Sections kept to use in any form. Without this they aren't offered. */
  blocks?: { list: readonly SavedBlock[]; save(block: { name: string; description: string; section: Section }): Promise<{ ok: true } | { ok: false; message: string }> } | undefined;
  /** What's being built is one section, to be kept as a block: there's nothing to set about a form. */
  oneSection?: boolean | undefined;
  /** Keeps a logo someone chose, and gives where it can be seen. Without these, logos aren't offered. */
  logos?: { add(file: File): Promise<{ fileId: string; width: number; height: number }>; url(fileId: string): string } | undefined;
  /** After a successful save, e.g. to refresh the publish panel. */
  onSaved?: (() => void) | undefined;
}

type EditTab = "questions" | "settings" | "theme" | "json";
type ViewTab = "preview" | "tester";

/**
 * The form builder: an outline and property editor on the left, a live
 * preview (the real respondent renderer) and logic tester on the right.
 * Every edit is undoable. Nothing reaches respondents until it's saved and
 * published.
 */
export function Builder({ initial, draftUpdatedAt: loadedAt, publishedIds, onSave, onSaved, canEmail, logos, blocks, oneSection = false }: BuilderProps) {
  const [history, setHistory] = useState<History<FormDefinition>>(() => startHistory(initial));
  const def = history.present;
  const [savedDef, setSavedDef] = useState<FormDefinition>(initial);
  const [draftUpdatedAt, setDraftUpdatedAt] = useState(loadedAt);
  const [selection, setSelection] = useState<Selection>({ kind: "form" });
  const [editTab, setEditTab] = useState<EditTab>("questions");
  const [viewTab, setViewTab] = useState<ViewTab>("preview");
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [answers, setAnswers] = useState<Answers>({});
  const [previewKey, setPreviewKey] = useState(0);
  const [today, setToday] = useState(() => todayIn(initial.settings.timezone));
  const locked = useMemo(() => new Set(publishedIds), [publishedIds]);
  const dirty = def !== savedDef;

  const result = useMemo(() => validateFormDefinition(def), [def]);
  const issueList = useMemo(() => (result.ok ? result.warnings : [...result.errors, ...result.warnings]), [result]);
  const errorCount = result.ok ? 0 : result.errors.length;
  const { index: issueIndex, counts } = useMemo(() => indexIssues(def, issueList), [def, issueList]);

  // The preview shows the latest definition without errors.
  const lastGood = useRef<PreparedForm | null>(null);
  if (result.ok) lastGood.current = { definition: result.definition, index: result.index, order: result.order };
  const prepared = lastGood.current;

  const apply = useCallback(
    (edit: (d: ops.Def) => ops.Def, key?: string): string | null => {
      try {
        const next = ops.tidyPeople(edit(history.present));
        setHistory((h) => record(h, next, key ?? null));
        return null;
      } catch (e) {
        if (e instanceof ops.BuilderError) {
          setStatus({ tone: "error", text: e.message });
          return e.message;
        }
        throw e;
      }
    },
    [history.present],
  );

  const create = useCallback(
    (edit: (d: ops.Def) => { def: ops.Def; id: string }, kind: "page" | "section" | "field") => {
      let made: string | null = null;
      apply((d) => {
        const out = edit(d);
        made = out.id;
        return out.def;
      });
      if (made) {
        setSelection({ kind, id: made });
        setEditTab("questions");
      }
    },
    [apply],
  );

  const insert = useCallback(
    (block: SavedBlock, at: { pageId: string; afterId?: string }) => {
      let renamed: Inserted["renamed"] | undefined;
      create((d) => {
        const done = insertSection(d, block.section, at);
        renamed = done.renamed;
        return done;
      }, "section");
      if (renamed) setStatus({ tone: "ok", text: `Added “${block.name}”.${renamed.length ? ` New IDs, as the form had these already: ${renamed.map((r) => `${r.from} is now ${r.to}`).join(", ")}.` : ""}` });
    },
    [create],
  );

  const save = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    setStatus(null);
    const sent = def;
    try {
      const out = await onSave(sent, draftUpdatedAt);
      if (out.ok) {
        setDraftUpdatedAt(out.draftUpdatedAt);
        setSavedDef(sent);
        setStatus({ tone: "ok", text: out.errors.length ? `Saved. ${out.errors.length} ${out.errors.length === 1 ? "problem needs" : "problems need"} fixing before publishing.` : "Saved." });
        onSaved?.();
      } else {
        setStatus({ tone: "error", text: out.message });
      }
    } catch {
      setStatus({ tone: "error", text: "That couldn't be saved. Check your connection and try again; your changes are still here." });
    } finally {
      setSaving(false);
    }
  }, [def, draftUpdatedAt, onSave, onSaved, saving]);

  // Ctrl/Cmd+S saves anywhere; Ctrl/Cmd+Z and Shift+Z undo and redo outside text boxes (which keep their own undo).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        void save();
        return;
      }
      const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]");
      if (typing) return;
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        setHistory(undo);
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        e.preventDefault();
        setHistory(redo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const previewSubmit = useCallback(
    async (s: { answers: Answers }) => {
      if (!prepared) return { ok: false as const, message: "Fix the problems in the form first." };
      const state = evaluateForm(prepared, s.answers, { today });
      const { title, message } = prepared.definition.settings.confirmation;
      return { ok: true as const, title: state.render(title), message: `${state.render(message)} (Preview: nothing was sent or saved.)`, reference: "PREV-IEW1" };
    },
    [prepared, today],
  );

  return (
    <div className="bd">
      <div className="bd-toolbar" role="toolbar" aria-label="Draft">
        <button type="button" className="bd-button" disabled={!canUndo(history)} onClick={() => setHistory(undo)} aria-keyshortcuts="Control+Z">
          Undo
        </button>
        <button type="button" className="bd-button" disabled={!canRedo(history)} onClick={() => setHistory(redo)} aria-keyshortcuts="Control+Shift+Z">
          Redo
        </button>
        <span className="bd-toolbar__state">
          {errorCount > 0 ? (
            <span className="bd-problem">
              {errorCount} {errorCount === 1 ? "problem" : "problems"} to fix before publishing
            </span>
          ) : (
            <span className="bd-ok">No problems</span>
          )}
          {result.warnings.length > 0 && <span className="bd-warn"> · {result.warnings.length} worth checking</span>}
        </span>
        <span className="bd-toolbar__save" role="status">
          {status ? <span className={status.tone === "error" ? "bd-problem" : "bd-ok"}>{status.text}</span> : dirty ? <span className="bd-hint">Unsaved changes</span> : null}
        </span>
        <button type="button" className="bd-button bd-button--primary" disabled={saving || !dirty} onClick={() => void save()} aria-keyshortcuts="Control+S">
          {saving ? "Saving…" : oneSection ? "Save block" : "Save draft"}
        </button>
      </div>

      <div className="bd-panes">
        <section className="bd-pane" aria-label="Edit">
          <Tabs<EditTab>
            label="Edit"
            current={editTab}
            onChange={setEditTab}
            tabs={[
              { id: "questions" as const, label: "Questions" },
              ...(oneSection ? [] : [{ id: "settings" as const, label: "Settings" }, { id: "theme" as const, label: "Theme" }, { id: "json" as const, label: "JSON" }]),
            ]}
          />
          <div role="tabpanel" id={`bd-panel-${editTab}`} aria-labelledby={`bd-tab-${editTab}`} className="bd-tabpanel">
            {editTab === "questions" && (
              <div className="bd-split">
                <Outline
                  def={def}
                  selection={selection}
                  onSelect={setSelection}
                  problemCounts={counts}
                  onDrop={(id, sectionId, index) => apply((d) => ops.moveFieldTo(d, id, sectionId, index))}
                />
                <Inspector def={def} selection={selection} issues={issueIndex} publishedIds={locked} apply={apply} create={create} select={setSelection} blocks={blocks && { ...blocks, insert }} oneSection={oneSection} />
              </div>
            )}
            {editTab === "settings" && <SettingsPanel def={def} issues={issueIndex} apply={apply} canEmail={canEmail} />}
            {editTab === "theme" && <ThemePanel def={def} apply={apply} issues={issueIndex} logos={logos} />}
            {editTab === "json" && <JsonPanel def={def} apply={apply} />}
          </div>
        </section>

        <section className="bd-pane bd-pane--view" aria-label="Try it">
          <Tabs<ViewTab>
            label="Try it"
            current={viewTab}
            onChange={setViewTab}
            tabs={[
              { id: "preview", label: "Preview" },
              { id: "tester", label: "Logic tester" },
            ]}
          />
          {!result.ok && prepared && <p className="bd-hint bd-stale">The preview shows the last version without problems.</p>}
          {prepared ? (
            <>
              {/* Kept mounted on both tabs so the answers survive switching. */}
              <div role="tabpanel" id="bd-panel-preview" aria-labelledby="bd-tab-preview" hidden={viewTab !== "preview"} className="bd-tabpanel">
                <div className="dk-root bd-preview" style={themeStyle(def.theme) as CSSProperties}>
                  {def.theme.logo && logos && <FormHeader definition={def} logoUrl={logos.url} />}
                  <div className="dk-main">
                    <h1>{prepared.definition.title}</h1>
                    {prepared.definition.description ? <p className="dk-intro">{prepared.definition.description}</p> : null}
                    <FormRenderer
                      key={previewKey}
                      definition={prepared.definition}
                      order={prepared.order}
                      today={today}
                      stamp=""
                      honeypotName="dk_preview_extra"
                      uploadUrl=""
                      onSubmit={previewSubmit}
                      onAnswersChange={setAnswers}
                      onSave={prepared.definition.settings.saveAndResume.enabled ? async () => ({ ok: false, message: "In the preview nothing is saved. Respondents get a private link here." }) : undefined}
                    />
                  </div>
                </div>
              </div>
              <div role="tabpanel" id="bd-panel-tester" aria-labelledby="bd-tab-tester" hidden={viewTab !== "tester"} className="bd-tabpanel">
                <LogicTester
                  prepared={prepared}
                  answers={answers}
                  today={today}
                  onToday={setToday}
                  onReset={() => {
                    setAnswers({});
                    setPreviewKey((k) => k + 1);
                  }}
                />
              </div>
            </>
          ) : (
            <p className="bd-hint">Fix the problems listed in the outline to see a preview.</p>
          )}
        </section>
      </div>
    </div>
  );
}

/** Groups validation problems by the page, section or field they're about, and the property within it. */
export function indexIssues(def: FormDefinition, issues: Issue[]): { index: IssueIndex; counts: Map<string, number> } {
  const index: IssueIndex = new Map();
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const owner = ownerOf(def, issue.path);
    const key = owner.id === "form" ? String(issue.path[0] ?? "") : String(issue.path[owner.depth] ?? "");
    const byKey = index.get(owner.id) ?? new Map<string, Issue[]>();
    byKey.set(key, [...(byKey.get(key) ?? []), issue]);
    index.set(owner.id, byKey);
    if (issue.severity !== "warning") counts.set(owner.id, (counts.get(owner.id) ?? 0) + 1);
  }
  return { index, counts };
}

function Tabs<T extends string>({ label, tabs, current, onChange }: { label: string; tabs: { id: T; label: string }[]; current: T; onChange(t: T): void }) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === current);
    const next = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next]!.id);
    requestAnimationFrame(() => document.getElementById(`bd-tab-${tabs[next]!.id}`)?.focus());
  };
  return (
    <div role="tablist" aria-label={label} className="bd-tabs" onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          id={`bd-tab-${t.id}`}
          aria-selected={t.id === current}
          aria-controls={`bd-panel-${t.id}`}
          tabIndex={t.id === current ? 0 : -1}
          className="bd-tab"
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** The whole definition as JSON, for copying or bulk edits. Applying it is one undoable step. */
function JsonPanel({ def, apply }: { def: FormDefinition; apply(edit: (d: ops.Def) => ops.Def): string | null }) {
  const [text, setText] = useState(() => JSON.stringify(def, null, 2));
  const [problem, setProblem] = useState<ReactNode>(null);
  useEffect(() => setText(JSON.stringify(def, null, 2)), [def]);
  const applyJson = () => {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      setProblem(`That isn't valid JSON: ${(e as Error).message}`);
      return;
    }
    const parsed = formDefinitionSchema.safeParse(raw);
    if (!parsed.success) {
      setProblem(
        <ul className="bd-problems">
          {parsed.error.issues.slice(0, 10).map((i, n) => (
            <li key={n} className="bd-problem">
              <span className="bd-mono">{i.path.join(".")}</span> {i.message}
            </li>
          ))}
        </ul>,
      );
      return;
    }
    setProblem(null);
    apply(() => parsed.data);
  };
  return (
    <div className="bd-inspector">
      <div className="bd-inspector__head">
        <p className="bd-kicker">JSON</p>
        <h2 className="bd-inspector__title">The form as data</h2>
      </div>
      <p className="bd-hint">For copying between forms or bulk changes. Applying replaces the whole draft; Undo brings it back.</p>
      <label htmlFor="bd-json" className="bd-label">
        Form definition
      </label>
      <textarea id="bd-json" className="bd-input bd-input--code bd-json" rows={28} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="bd-actions">
        <button type="button" className="bd-button" onClick={applyJson}>
          Apply JSON
        </button>
        <button type="button" className="bd-button" onClick={() => setText(JSON.stringify(def, null, 2))}>
          Discard changes
        </button>
      </div>
      {problem ? (
        <div role="alert" className="bd-problem">
          {problem}
        </div>
      ) : null}
    </div>
  );
}
