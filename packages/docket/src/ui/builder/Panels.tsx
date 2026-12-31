"use client";

import { useEffect, useMemo, useState } from "react";
import { checkAnswers } from "../../engine/check";
import { evaluateForm, type LogicProblem, type PreparedForm } from "../../engine/evaluate";
import { FONTS_CSS, FORM_FONTS, formFont, SYSTEM_FONT } from "../../schema/fonts";
import type { FormDefinition, Theme } from "../../schema/form";
import type { BuilderProps } from "./Builder";
import type { Issue } from "../../schema/structure";
import { BoolProp, ListProp, NumberProp, SelectProp, TextProp } from "./controls";
import { themeContrast } from "./contrast";
import type { IssueIndex } from "./Inspector";
import { People } from "./People";
import * as ops from "./ops";

type Apply = (edit: (d: ops.Def) => ops.Def, key?: string) => string | null;

const settingIssues = (issues: IssueIndex, block: string): Issue[] | undefined => {
  const own = issues.get("form")?.get("settings");
  return own?.filter((i) => i.path[1] === block);
};

/** Problems with one part of the emailed receipt. */
const settingWarnings = (issues: IssueIndex, part: string): Issue[] | undefined => settingIssues(issues, "receipt")?.filter((i) => i.path[3] === part);

/** Everything about the form that isn't a question: workflow, saving, receipts, spam, retention. */
export function SettingsPanel({ def, issues, apply, canEmail = false }: { def: FormDefinition; issues: IssueIndex; apply: Apply; /** The platform can send mail. */ canEmail?: boolean }) {
  const s = def.settings;
  const email = s.receipt.email;
  const emailFields = def.pages.flatMap((p) => p.sections.flatMap((x) => x.fields.filter((f) => f.type === "email")));
  const emailIssues = settingIssues(issues, "receipt")?.filter((i) => i.path[3] !== "intro");
  return (
    <div className="bd-inspector">
      <div className="bd-inspector__head">
        <p className="bd-kicker">Form settings</p>
        <h2 className="bd-inspector__title">How the form behaves</h2>
      </div>

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Layout</legend>
        <SelectProp
          label="Questions are shown"
          value={s.display.mode}
          options={[
            { value: "auto", label: "Together, a page at a time" },
            { value: "one_at_a_time", label: "One at a time" },
          ]}
          onChange={(v) => apply((d) => ops.updateSettings(d, "display", { mode: v ?? "auto" }))}
        />
        <SelectProp
          label={s.display.mode === "auto" ? "Progress on multi-page forms" : "Progress"}
          value={s.display.progress}
          options={[
            { value: "steps", label: s.display.mode === "auto" ? "Step 2 of 4" : "Question 2 of 4" },
            { value: "bar", label: s.display.mode === "auto" ? "Step 2 of 4, with a bar" : "Question 2 of 4, with a bar" },
            { value: "none", label: "Don't show" },
          ]}
          onChange={(v) => apply((d) => ops.updateSettings(d, "display", { progress: v ?? "steps" }))}
        />
        <p className="bd-hint">{s.display.mode === "auto" ? "One page scrolls; several pages show as steps with Back and Continue." : "Enter goes on to the next question. Text goes with the question after it, and repeating groups show a row at a time."}</p>
        <TextProp
          label="Time zone"
          hint="For today() in logic and dates people see, e.g. America/Chicago or Europe/London. UTC if empty."
          code
          value={s.timezone}
          issues={settingIssues(issues, "timezone")}
          onChange={(v) => apply((d) => ops.setTimezone(d, v || undefined), "settings.timezone")}
        />
      </fieldset>

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Save and finish later</legend>
        <BoolProp label="Let people save and come back with a private link" value={s.saveAndResume.enabled} onChange={(v) => apply((d) => ops.updateSettings(d, "saveAndResume", { enabled: v }))} />
        <NumberProp
          label="Links work for (days)"
          step={1}
          value={s.saveAndResume.expiresDays}
          issues={settingIssues(issues, "saveAndResume")}
          onChange={(v) => apply((d) => ops.updateSettings(d, "saveAndResume", { expiresDays: v ?? 30 }), "settings.expires")}
        />
      </fieldset>

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">After submitting</legend>
        <TextProp
          label="Thank-you heading"
          value={s.confirmation.title}
          issues={settingIssues(issues, "confirmation")}
          onChange={(v) => apply((d) => ops.updateSettings(d, "confirmation", { title: v }), "settings.ctitle")}
        />
        <TextProp
          label="Thank-you message"
          multiline
          hint="Say what happens next and when. Use {{ question_id }} to include an answer."
          value={s.confirmation.message}
          onChange={(v) => apply((d) => ops.updateSettings(d, "confirmation", { message: v }), "settings.cmessage")}
        />
        <BoolProp label="Offer a printable copy of the answers" value={s.receipt.enabled} onChange={(v) => apply((d) => ops.updateSettings(d, "receipt", { enabled: v }))} />
        <BoolProp
          label="Include the answers in the copy"
          disabled={!s.receipt.enabled && !email}
          value={s.receipt.includeAnswers}
          onChange={(v) => apply((d) => ops.updateSettings(d, "receipt", { includeAnswers: v }))}
        />
        {/* Shown with mail off too if it can't be published as it is, so it can be put right. */}
        {(canEmail || emailIssues?.length) && (
          <>
            <SelectProp
              label="Email a copy to"
              hint={emailFields.length ? "Sent to the answer of that question. Nobody is emailed if it's left blank." : "Add an email question to the form to offer this."}
              value={email?.fieldId}
              issues={emailIssues}
              options={[
                { value: "", label: "Nobody" },
                ...emailFields.map((f) => ({ value: f.id, label: `${f.label} (${f.id})` })),
                ...(email && !emailFields.some((f) => f.id === email.fieldId) ? [{ value: email.fieldId, label: `${email.fieldId} (not an email question)` }] : []),
              ]}
              onChange={(v) => apply((d) => ops.updateSettings(d, "receipt", { email: v ? { ...d.settings.receipt.email, fieldId: v } : null }))}
            />
            {email && (
              <>
                <TextProp
                  label="Subject"
                  placeholder={`Your answers: ${def.title}`}
                  value={email.subject}
                  onChange={(v) => apply((d) => ops.updateSettings(d, "receipt", { email: { ...email, subject: v || undefined } }), "settings.esubject")}
                />
                <TextProp
                  label="Opening words"
                  multiline
                  hint="Said before the reference and the answers. Plain text. Use {{ question_id }} to include an answer."
                  issues={settingWarnings(issues, "intro")}
                  value={email.intro}
                  onChange={(v) => apply((d) => ops.updateSettings(d, "receipt", { email: { ...email, intro: v || undefined } }), "settings.eintro")}
                />
              </>
            )}
          </>
        )}
      </fieldset>

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Inbox workflow</legend>
        <ListProp
          label="Stages"
          hint="IDs in order, separated by commas. New responses start at the first."
          value={s.docket.statuses}
          issues={settingIssues(issues, "docket")}
          onChange={(v) => apply((d) => ops.updateSettings(d, "docket", { statuses: v ?? [] }), "settings.statuses")}
        />
        {s.docket.statuses.map((stage) => (
          <NumberProp
            key={stage}
            label={`Days at “${stage}” before it's late`}
            step={1}
            value={s.docket.targetDays?.[stage]}
            onChange={(v) =>
              apply((d) => {
                const { [stage]: _was, ...rest } = d.settings.docket.targetDays ?? {};
                const next = v ? { ...rest, [stage]: Math.round(v) } : rest;
                return ops.updateSettings(d, "docket", { targetDays: Object.keys(next).length ? next : undefined });
              }, `settings.target.${stage}`)
            }
          />
        ))}
        <p className="bd-hint">Leave these empty for no target. Late ones are pointed out in Responses.</p>
        <ListProp label="Decisions" value={s.docket.outcomes} onChange={(v) => apply((d) => ops.updateSettings(d, "docket", { outcomes: v ?? [] }), "settings.outcomes")} />
        <ListProp
          label="Decisions that need a reason"
          value={s.docket.reasonRequiredFor}
          onChange={(v) => apply((d) => ops.updateSettings(d, "docket", { reasonRequiredFor: v ?? [] }), "settings.reasons")}
        />
      </fieldset>

      <People def={def} issues={settingIssues(issues, "participants")} apply={apply} />

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Changing answers</legend>
        <BoolProp
          label="Let people change what they sent, with a private link"
          hint="They're given the link when they send the form. You can see what they changed. It stops once there's a decision, or the response or the form is closed."
          disabled={s.participants.length > 0}
          value={s.respondentEdit.enabled && !s.participants.length}
          onChange={(v) => apply((d) => ops.updateSettings(d, "respondentEdit", { enabled: v }))}
        />
        {s.respondentEdit.enabled && !s.participants.length && (
          <SelectProp
            label="Until the response reaches"
            value={s.respondentEdit.untilStatus}
            issues={settingIssues(issues, "respondentEdit")}
            options={[
              { value: "", label: "A decision" },
              ...s.docket.statuses.slice(1).map((id) => ({ value: id, label: id })),
              ...(s.respondentEdit.untilStatus && !s.docket.statuses.slice(1).includes(s.respondentEdit.untilStatus) ? [{ value: s.respondentEdit.untilStatus, label: `${s.respondentEdit.untilStatus} (not a later stage)` }] : []),
            ]}
            onChange={(v) => apply((d) => ops.updateSettings(d, "respondentEdit", { untilStatus: v || undefined }))}
          />
        )}
      </fieldset>

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Keeping data</legend>
        <BoolProp
          label="Count how far people get"
          hint="How many open the form, reach each page and send it, and where they stop. Only numbers: no answers, and nothing about anyone. See them under Insights."
          value={s.analytics.enabled}
          onChange={(v) => apply((d) => ops.updateSettings(d, "analytics", { enabled: v }))}
        />
        <NumberProp
          label="Delete responses after (days)"
          hint="Counted from submission. Leave empty to keep responses until someone deletes them."
          step={1}
          value={s.retention.deleteAfterDays ?? undefined}
          issues={settingIssues(issues, "retention")}
          onChange={(v) => apply((d) => ops.updateSettings(d, "retention", { deleteAfterDays: v ?? null }), "settings.retention")}
        />
      </fieldset>

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Spam protection</legend>
        <BoolProp label="Hidden trap field for bots" value={s.spam.honeypot} onChange={(v) => apply((d) => ops.updateSettings(d, "spam", { honeypot: v }))} />
        <NumberProp
          label="Responses per hour from one connection"
          step={1}
          value={s.spam.rateLimitPerHour}
          issues={settingIssues(issues, "spam")}
          onChange={(v) => apply((d) => ops.updateSettings(d, "spam", { rateLimitPerHour: v ?? 20 }), "settings.rate")}
        />
        <SelectProp
          label="Browser check"
          hint="A short calculation the browser does in the background. No third party, no puzzles for people."
          value={s.spam.captcha}
          options={[
            { value: "none", label: "Off" },
            { value: "altcha", label: "On" },
          ]}
          onChange={(v) => apply((d) => ops.updateSettings(d, "spam", { captcha: v ?? "none" }))}
        />
      </fieldset>

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Other websites</legend>
        <BoolProp
          label="Let other websites show this form in their pages"
          hint="Publish, then copy the code from this form's Embed panel. Turning it off and publishing stops it straight away. The form's own link always works."
          value={s.embed.enabled}
          onChange={(v) => apply((d) => ops.updateSettings(d, "embed", { enabled: v }))}
        />
      </fieldset>

      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Branding</legend>
        <BoolProp label="Show “Made with Docket” at the bottom" value={s.branding.showFooter} onChange={(v) => apply((d) => ops.updateSettings(d, "branding", { showFooter: v }))} />
      </fieldset>
    </div>
  );
}

const COLOR_LABELS: Record<keyof Theme["colors"], string> = {
  primary: "Main colour (buttons, links)",
  background: "Page background",
  surface: "Panels",
  text: "Text",
  muted: "Secondary text",
  error: "Errors",
};

/** Colours and corners for the respondent page, with a contrast check against WCAG 2.2 AA. */
type Logos = NonNullable<BuilderProps["logos"]>;

/** Choosing the logo, and saying what it shows. */
function LogoProp({ def, apply, issues, logos }: { def: FormDefinition; apply: Apply; issues: IssueIndex; logos: Logos }) {
  const { logo } = def.theme;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function choose(file: File) {
    setBusy(true);
    setError(undefined);
    try {
      const { fileId, width, height } = await logos.add(file);
      apply((d) => ops.updateTheme(d, { logo: { alt: "", ...d.theme.logo, fileId, width, height } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="bd-fieldset">
      <legend className="bd-legend">Logo</legend>
      {logo && <img className="bd-logo" src={logos.url(logo.fileId)} alt="The logo now" width={logo.width} height={logo.height} />}
      <label className="bd-prop">
        <span className="bd-prop__label">{logo ? "Change the logo" : "Add a logo"}</span>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void choose(file);
          }}
        />
      </label>
      <p className="bd-hint">PNG, JPEG, WebP or SVG, up to 512 KB. In an SVG, turn text into shapes first, or it may look different.</p>
      <p className={error ? "bd-problem" : "bd-hint"} role="status">
        {busy ? "Adding…" : error}
      </p>
      {logo && (
        <>
          {!logo.decorative && (
            <TextProp
              label="What the logo says"
              hint="Read out to people who can't see it, such as “Acme Housing”."
              value={logo.alt}
              issues={issues.get("form")?.get("theme")}
              onChange={(alt) => apply((d) => ops.updateTheme(d, { logo: { ...d.theme.logo!, alt: alt ?? "" } }), "theme.logo.alt")}
            />
          )}
          <BoolProp
            label="It's only decorative"
            hint="Nothing is read out for it. Right if the form's title already says whose it is."
            value={!!logo.decorative}
            onChange={(v) =>
              apply((d) => {
                const { decorative: _was, ...rest } = d.theme.logo!;
                return ops.updateTheme(d, { logo: v ? { ...rest, alt: "", decorative: true } : rest });
              })
            }
          />
          <button type="button" className="bd-button" onClick={() => apply((d) => ops.updateTheme(d, { logo: undefined }))}>
            Remove the logo
          </button>
        </>
      )}
    </fieldset>
  );
}

function FontProp({ def, apply }: { def: FormDefinition; apply: Apply }) {
  const fonts = [{ id: "system", name: "The reader's own", family: SYSTEM_FONT }, ...FORM_FONTS];
  return (
    <fieldset className="bd-fieldset">
      <legend className="bd-legend">Font</legend>
      <link rel="stylesheet" href={FONTS_CSS} precedence="default" />
      {fonts.map((f) => (
        <label key={f.id} className="bd-font">
          <input type="radio" name="bd-font" checked={(formFont(def.theme.font)?.id ?? "system") === f.id} onChange={() => apply((d) => ops.updateTheme(d, { font: f.id }))} />
          <span>
            <span className="bd-font__name">{f.name}</span>
            <span className="bd-font__sample" style={{ fontFamily: f.family }}>
              What is your full name? 0123456789
            </span>
          </span>
        </label>
      ))}
      <p className="bd-hint">Fonts are kept here and never loaded from other sites.</p>
    </fieldset>
  );
}

export function ThemePanel({ def, apply, issues, logos }: { def: FormDefinition; apply: Apply; issues: IssueIndex; logos?: Logos | undefined }) {
  const colors = def.theme.colors;
  const checks = themeContrast(colors);
  const failing = checks.filter((c) => !c.ok);
  return (
    <div className="bd-inspector">
      <div className="bd-inspector__head">
        <p className="bd-kicker">Theme</p>
        <h2 className="bd-inspector__title">How the form looks</h2>
      </div>
      <fieldset className="bd-fieldset">
        <legend className="bd-legend">Colours</legend>
        {(Object.keys(COLOR_LABELS) as (keyof Theme["colors"])[]).map((key) => (
          <ColorProp key={key} label={COLOR_LABELS[key]} value={colors[key]} onChange={(v) => apply((d) => ops.updateTheme(d, { colors: { [key]: v } }), `theme.${key}`)} />
        ))}
      </fieldset>
      <SelectProp<Theme["radius"]>
        label="Corners"
        value={def.theme.radius}
        options={[
          { value: "none", label: "Square" },
          { value: "sm", label: "Slightly rounded" },
          { value: "md", label: "Rounded" },
          { value: "lg", label: "Very rounded" },
        ]}
        onChange={(v) => apply((d) => ops.updateTheme(d, { radius: v ?? "md" }))}
      />
      <FontProp def={def} apply={apply} />
      {logos && <LogoProp def={def} apply={apply} issues={issues} logos={logos} />}

      <section className="bd-contrast" aria-labelledby="bd-contrast-h">
        <h3 id="bd-contrast-h" className="bd-legend">
          Contrast check
        </h3>
        <p className={failing.length ? "bd-problem" : "bd-ok"} role="status">
          {failing.length ? `${failing.length} of ${checks.length} colour pairs are too faint to read easily (WCAG 2.2 AA).` : "Every colour pair is easy to read (WCAG 2.2 AA)."}
        </p>
        <ul className="bd-contrast__list">
          {checks.map((c) => (
            <li key={c.pair} className={c.ok ? undefined : "bd-contrast--fail"}>
              <span>{c.pair}</span>
              <span className="bd-mono">
                {c.ratio.toFixed(2)}:1 {c.ok ? "" : `(needs ${c.needs}:1)`}
              </span>
            </li>
          ))}
        </ul>
        <button type="button" className="bd-button" onClick={() => apply((d) => ops.updateTheme(d, { colors: { ...DEFAULT_COLORS }, radius: "md", font: "system" }))}>
          Reset to the default theme
        </button>
      </section>
    </div>
  );
}

const DEFAULT_COLORS: Theme["colors"] = { primary: "#2F5D50", background: "#FFFFFF", surface: "#F6F7F5", text: "#1B1F1D", muted: "#5B635F", error: "#B3261E" };

function ColorProp({ label, value, onChange }: { label: string; value: string; onChange(v: string): void }) {
  const [text, setText] = useState(value);
  // Undo, redo or a reset changed the colour: show it.
  useEffect(() => setText(value), [value]);
  const id = `bd-color-${label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div className="bd-prop bd-color">
      <label htmlFor={id} className="bd-label">
        {label}
      </label>
      <div className="bd-color__row">
        <input type="color" aria-label={`${label}: picker`} value={value.toLowerCase()} onChange={(e) => {
          setText(e.target.value.toUpperCase());
          onChange(e.target.value.toUpperCase());
        }} />
        <input
          id={id}
          className="bd-input bd-input--code bd-input--short"
          value={text}
          spellCheck={false}
          onChange={(e) => {
            setText(e.target.value);
            if (/^#[0-9A-Fa-f]{6}$/.test(e.target.value)) onChange(e.target.value.toUpperCase());
          }}
        />
      </div>
    </div>
  );
}

/**
 * Try answers in the preview and see what the logic does: which questions
 * show, which are required, what calculated values come to, and what would be
 * refused on submit. Uses the same engine as the server.
 */
export function LogicTester({ prepared, answers, today, onToday, onReset }: { prepared: PreparedForm; answers: unknown; today: string; onToday(v: string): void; onReset(): void }) {
  const { state, problems, refused } = useMemo(() => {
    const problems: LogicProblem[] = [];
    const state = evaluateForm(prepared, answers, { today, report: (p) => problems.push(p) });
    return { state, problems, refused: checkAnswers(prepared, state, answers) };
  }, [prepared, answers, today]);
  const fields = [...prepared.index.fields.values()].filter((e) => e.field.type !== "content" && !e.group);
  const shown = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v));

  return (
    <div className="bd-tester">
      <p className="bd-hint">Fill in the preview and watch the logic here. Nothing is sent or saved.</p>
      <div className="bd-tester__tools">
        <div className="bd-prop">
          <label htmlFor="bd-today" className="bd-label">
            Pretend today is
          </label>
          <input id="bd-today" type="date" className="bd-input bd-input--short" value={today} onChange={(e) => e.target.value && onToday(e.target.value)} />
        </div>
        <button type="button" className="bd-button" onClick={onReset}>
          Clear the answers
        </button>
      </div>

      {problems.length > 0 && (
        <section aria-labelledby="bd-tester-problems">
          <h3 id="bd-tester-problems" className="bd-legend">
            Logic problems ({problems.length})
          </h3>
          <ul className="bd-problems">
            {problems.map((p, i) => (
              <li key={i} className="bd-problem">
                <span className="bd-mono">{p.fieldId}</span> {p.where}: {p.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      <table className="bd-table bd-tester__table">
        <caption className="bd-legend">Questions with these answers</caption>
        <thead>
          <tr>
            <th scope="col">ID</th>
            <th scope="col">Shown</th>
            <th scope="col">Required</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {fields.map(({ field }) => {
            const s = state.fields[field.id];
            return (
              <tr key={field.id} className={s?.visible ? undefined : "bd-dim"}>
                <th scope="row" className="bd-mono">
                  {field.id}
                </th>
                <td>{s?.visible ? "Yes" : "No"}</td>
                <td>{s?.required ? "Yes" : "No"}</td>
                <td className="bd-mono bd-value">{field.type === "group" ? `${state.rows[field.id]?.length ?? 0} rows` : shown(s?.value)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <section aria-labelledby="bd-tester-refused">
        <h3 id="bd-tester-refused" className="bd-legend">
          On submit
        </h3>
        {refused.length === 0 ? (
          <p className="bd-ok">These answers would be accepted.</p>
        ) : (
          <ul className="bd-problems">
            {refused.map((e, i) => (
              <li key={i} className="bd-problem bd-problem--warning">
                <span className="bd-mono">{e.key}</span>: {e.message}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
