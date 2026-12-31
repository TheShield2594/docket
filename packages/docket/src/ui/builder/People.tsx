import type { FormDefinition } from "../../schema/form";
import type { Issue } from "../../schema/structure";
import { BoolProp, Problems, SelectProp, TextProp } from "./controls";
import * as ops from "./ops";

/** Several people filling in one response, one after another: who they are, and which sections are whose. */
export function People({ def, issues, apply }: { def: FormDefinition; issues: Issue[] | undefined; apply: (edit: (d: ops.Def) => ops.Def, key?: string) => string | null }) {
  const people = def.settings.participants;
  const { statuses } = def.settings.docket;
  const about = (i: number, key: string) => issues?.filter((x) => x.path[2] === i && x.path[3] === key);
  const change = (i: number, patch: Partial<ops.Person>, key?: string) => apply((d) => ops.updatePerson(d, i, patch), key);
  return (
    <fieldset className="bd-fieldset">
      <legend className="bd-legend">Several people</legend>
      <BoolProp
        label="More than one person fills this in, in turn"
        hint="Such as an applicant and then their employer. Each has some of the sections, and sends the next one a private link. Nobody needs an account."
        value={people.length > 0}
        onChange={(v) => apply((d) => ops.setSeveral(d, v))}
      />
      {people.length > 0 && (
        <>
          <Problems id="people" issues={issues?.filter((x) => x.path.length === 2)} />
          {people.map((p, i) => (
            <fieldset key={p.id} className="bd-fieldset">
              <legend className="bd-legend">
                {i + 1}. {p.label}
              </legend>
              <TextProp label="What they're called" value={p.label} issues={about(i, "label")} onChange={(v) => change(i, { label: v ?? "" }, `person.${p.id}.label`)} />
              <Problems id={`person-${p.id}`} issues={about(i, "sections")} />
              {i > 0 && <BoolProp label="They can read all the earlier answers" hint="Otherwise their browser is only given the earlier answers that their own questions use." value={p.seesEarlier} onChange={(v) => change(i, { seesEarlier: v })} />}
              <SelectProp
                label="Once they've sent their part, move it to"
                value={p.moveTo}
                issues={about(i, "moveTo")}
                options={[{ value: "", label: i ? "Leave it where it is" : `${statuses[0]} (the first stage)` }, ...statuses.slice(i ? 0 : 1).map((s) => ({ value: s, label: s }))]}
                onChange={(v) => change(i, { moveTo: v || undefined })}
              />
              <p className="bd-row-actions">
                <button type="button" className="bd-button" disabled={i === 0} onClick={() => apply((d) => ops.movePerson(d, i, -1))} aria-label={`Move ${p.label} earlier`}>
                  Earlier
                </button>{" "}
                <button type="button" className="bd-button" disabled={i === people.length - 1} onClick={() => apply((d) => ops.movePerson(d, i, 1))} aria-label={`Move ${p.label} later`}>
                  Later
                </button>{" "}
                <button type="button" className="bd-button" disabled={people.length <= 2} onClick={() => apply((d) => ops.removePerson(d, i))} aria-label={`Remove ${p.label}`}>
                  Remove
                </button>
              </p>
            </fieldset>
          ))}
          <button type="button" className="bd-button" disabled={people.length >= 10} onClick={() => apply(ops.addPerson)}>
            Add a person
          </button>
          <fieldset className="bd-fieldset">
            <legend className="bd-legend">Who fills in what</legend>
            {def.pages.flatMap((page, pi) =>
              page.sections.map((s, si) => (
                <SelectProp
                  key={s.id}
                  label={[page.title || `Page ${pi + 1}`, s.title || (page.sections.length > 1 ? `Section ${si + 1}` : "")].filter(Boolean).join(": ")}
                  value={people.find((p) => p.sections.includes(s.id))?.id}
                  options={people.map((p) => ({ value: p.id, label: p.label }))}
                  onChange={(v) => apply((d) => ops.giveSection(d, s.id, v!))}
                />
              )),
            )}
          </fieldset>
          <p className="bd-hint">Once someone sends their part it can&apos;t be changed, so “Changing answers” is off for this form. Links work for as long as “Save and finish later” says, and stop while the form is closed. The preview shows everybody&apos;s questions.</p>
        </>
      )}
    </fieldset>
  );
}
