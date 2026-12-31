"use client";

import { useEffect, useId, useState } from "react";
import { AUTOCOMPLETE_TOKENS, FIELD_TYPES, canPrefill, type Field, type FieldType, type Option, type Prefill, type ValidationRule } from "../../schema/fields";
import type { FormDefinition, Section } from "../../schema/form";
import type { Issue } from "../../schema/structure";
import { BoolProp, ListProp, NumberProp, Problems, SelectProp, TextProp } from "./controls";
import type { Selection } from "./Outline";
import { missingFrom } from "./blocks";
import type { BuilderProps, SavedBlock } from "./Builder";
import * as ops from "./ops";

/** Problems keyed by owner ID, then by the property they're about ("" for the owner itself). */
export type IssueIndex = Map<string, Map<string, Issue[]>>;

export interface InspectorProps {
  def: FormDefinition;
  selection: Selection;
  issues: IssueIndex;
  publishedIds: ReadonlySet<string>;
  /** Applies an edit. `key` groups keystrokes into one undo step. Returns the reason if the edit wasn't possible. */
  apply(edit: (d: ops.Def) => ops.Def, key?: string): string | null;
  /** Applies an edit that creates something, then selects it. */
  create(edit: (d: ops.Def) => { def: ops.Def; id: string }, kind: "page" | "section" | "field"): void;
  select(s: Selection): void;
  blocks?: (NonNullable<BuilderProps["blocks"]> & { insert(block: SavedBlock, at: { pageId: string; afterId?: string }): void }) | undefined;
  /** There's only the one section, and it stays that way. */
  oneSection?: boolean | undefined;
}

const LOGIC_HINT = (
  <>
    For example <code>age &gt;= 65</code> or <code>has_dependents == &quot;yes&quot;</code>. Refer to questions by their ID.
  </>
);

export function Inspector(props: InspectorProps) {
  const { def, selection } = props;
  if (selection.kind === "form") return <FormInspector {...props} />;
  if (selection.kind === "page") {
    const page = def.pages.find((p) => p.id === selection.id);
    return page ? <PageInspector {...props} id={page.id} /> : <Gone />;
  }
  if (selection.kind === "section") {
    return def.pages.some((p) => p.sections.some((s) => s.id === selection.id)) ? <SectionInspector {...props} id={selection.id} /> : <Gone />;
  }
  const field = ops.findField(def, selection.id);
  return field ? <FieldInspector {...props} field={field} /> : <Gone />;
}

function Gone() {
  return <p className="bd-hint">That item no longer exists. Choose something in the outline.</p>;
}

const at = (props: InspectorProps, owner: string, key = "") => props.issues.get(owner)?.get(key);

function Heading({ kicker, title }: { kicker: string; title: string }) {
  return (
    <div className="bd-inspector__head">
      <p className="bd-kicker">{kicker}</p>
      <h2 className="bd-inspector__title">{title}</h2>
    </div>
  );
}

function Actions({ children }: { children: React.ReactNode }) {
  return (
    <div className="bd-actions" role="group" aria-label="Arrange">
      {children}
    </div>
  );
}

function AddField({ label, onAdd, allowGroup = true }: { label: string; onAdd(type: FieldType): void; allowGroup?: boolean }) {
  const id = useId();
  const [type, setType] = useState<FieldType>("text");
  return (
    <div className="bd-add">
      <label htmlFor={id} className="bd-label">
        {label}
      </label>
      <div className="bd-add__row">
        <select id={id} className="bd-input" value={type} onChange={(e) => setType(e.target.value as FieldType)}>
          {ops.typesFor(FIELD_TYPES, !allowGroup).map((t) => (
            <option key={t} value={t}>
              {ops.FIELD_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <button type="button" className="bd-button" onClick={() => onAdd(type)}>
          Add
        </button>
      </div>
    </div>
  );
}

type Blocks = NonNullable<InspectorProps["blocks"]>;

/** Finds a kept section and puts a copy of it here. */
function InsertBlock({ blocks, label, at }: { blocks: Blocks; label: string; at: { pageId: string; afterId?: string } }) {
  const id = useId();
  const [q, setQ] = useState("");
  if (!blocks.list.length) return null;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = blocks.list.filter((b) => words.every((w) => `${b.name} ${b.description}`.toLowerCase().includes(w)));
  return (
    <details className="bd-blocks">
      <summary>{label}</summary>
      <label htmlFor={id} className="bd-label">
        Find a block
      </label>
      <input id={id} type="search" className="bd-input" value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="bd-visually-hidden" role="status">
        {q ? `${found.length} found` : ""}
      </p>
      {found.length ? (
        <ul className="bd-blocks__list">
          {found.map((b) => (
            <li key={b.id}>
              <button type="button" className="bd-button" onClick={() => blocks.insert(b, at)}>
                {b.name}
              </button>
              {b.description && <p className="bd-hint">{b.description}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="bd-hint">No block has those words in it.</p>
      )}
    </details>
  );
}

function SaveAsBlock({ blocks, section }: { blocks: Blocks; section: Section }) {
  const [name, setName] = useState(section.title ?? "");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string }>();
  const missing = missingFrom(section);
  const save = async () => {
    setBusy(true);
    const out = await blocks.save({ name, description, section }).catch(() => ({ ok: false as const, message: "Couldn't reach the server. Check your connection and try again." }));
    setSaid(out.ok ? { ok: true, text: `Kept as “${name.trim()}”. Any form can use it now.` } : { ok: false, text: out.message });
    setBusy(false);
  };
  return (
    <details className="bd-blocks">
      <summary>Save this section as a block</summary>
      <p className="bd-hint">Keeps a copy to put in other forms. Later changes here don&apos;t change the block, nor the other way round.</p>
      <TextProp label="Block's name" value={name} onChange={setName} />
      <TextProp label="What it's for" value={description} onChange={setDescription} />
      {missing.length > 0 && <p className="bd-warn">Its logic uses questions that aren&apos;t in it: {missing.join(", ")}. A form it&apos;s put in needs them too.</p>}
      <button type="button" className="bd-button" disabled={busy || !name.trim()} onClick={() => void save()}>
        Save as a block
      </button>
      <p role="status" className={said?.ok ? "bd-ok" : "bd-problem"}>
        {said?.text}
      </p>
    </details>
  );
}

function FormInspector(props: InspectorProps) {
  const { def, apply, create } = props;
  return (
    <div className="bd-inspector">
      <Heading kicker="Form" title={def.title || "Untitled form"} />
      <Problems id="form-problems" issues={at(props, "form")} />
      <TextProp label="Title" value={def.title} issues={at(props, "form", "title")} onChange={(v) => apply((d) => ops.updateForm(d, { title: v }), "form.title")} />
      <TextProp
        label="Introduction"
        hint="Shown under the title. Say how long it takes and what people need to hand."
        multiline
        value={def.description}
        issues={at(props, "form", "description")}
        onChange={(v) => apply((d) => ops.updateForm(d, { description: v }), "form.description")}
      />
      {!props.oneSection && <Actions>
        <button type="button" className="bd-button" onClick={() => create((d) => ops.addPage(d), "page")}>
          Add a page
        </button>
      </Actions>}
    </div>
  );
}

function PageInspector(props: InspectorProps & { id: string }) {
  const { def, id, apply, create, select } = props;
  const index = def.pages.findIndex((p) => p.id === id);
  const page = def.pages[index]!;
  return (
    <div className="bd-inspector">
      <Heading kicker={`Page ${index + 1} of ${def.pages.length}`} title={page.title || `Page ${index + 1}`} />
      <Problems id="page-problems" issues={at(props, id)} />
      <TextProp label="Page title" hint="Shown as the step's heading." value={page.title} issues={at(props, id, "title")} onChange={(v) => apply((d) => ops.updatePage(d, id, { title: v }), `${id}.title`)} />
      <TextProp
        label="Show this page only if"
        hint={LOGIC_HINT}
        code
        value={page.visibleIf}
        issues={at(props, id, "visibleIf")}
        onChange={(v) => apply((d) => ops.updatePage(d, id, { visibleIf: v }), `${id}.visibleIf`)}
      />
      {props.blocks && <InsertBlock blocks={props.blocks} label="Insert a block" at={{ pageId: id }} />}
      {!props.oneSection && <Actions>
        <button type="button" className="bd-button" disabled={index === 0} onClick={() => apply((d) => ops.movePage(d, id, -1))}>
          Move up
        </button>
        <button type="button" className="bd-button" disabled={index === def.pages.length - 1} onClick={() => apply((d) => ops.movePage(d, id, 1))}>
          Move down
        </button>
        <button type="button" className="bd-button" onClick={() => create((d) => ops.addSection(d, id), "section")}>
          Add a section
        </button>
        <button type="button" className="bd-button" onClick={() => create((d) => ops.addPage(d, id), "page")}>
          Add a page after
        </button>
        <button
          type="button"
          className="bd-button bd-button--danger"
          disabled={def.pages.length === 1}
          onClick={() => {
            apply((d) => ops.removePage(d, id));
            select({ kind: "form" });
          }}
        >
          Remove page
        </button>
      </Actions>}
    </div>
  );
}

function SectionInspector(props: InspectorProps & { id: string }) {
  const { def, id, apply, create, select } = props;
  const page = def.pages.find((p) => p.sections.some((s) => s.id === id))!;
  const index = page.sections.findIndex((s) => s.id === id);
  const section = page.sections[index]!;
  return (
    <div className="bd-inspector">
      <Heading kicker="Section" title={section.title || "Section"} />
      <Problems id="section-problems" issues={at(props, id)} />
      <AddField label="Add a question to this section" onAdd={(type) => create((d) => ops.addField(d, id, type), "field")} />
      {props.blocks && <InsertBlock blocks={props.blocks} label="Insert a block below" at={{ pageId: page.id, afterId: id }} />}
      {props.blocks && <SaveAsBlock key={id} blocks={props.blocks} section={section} />}
      <TextProp label="Section heading" value={section.title} issues={at(props, id, "title")} onChange={(v) => apply((d) => ops.updateSection(d, id, { title: v }), `${id}.title`)} />
      <TextProp
        label="Section description"
        multiline
        value={section.description}
        issues={at(props, id, "description")}
        onChange={(v) => apply((d) => ops.updateSection(d, id, { description: v }), `${id}.description`)}
      />
      <TextProp
        label="Show this section only if"
        hint={LOGIC_HINT}
        code
        value={section.visibleIf}
        issues={at(props, id, "visibleIf")}
        onChange={(v) => apply((d) => ops.updateSection(d, id, { visibleIf: v }), `${id}.visibleIf`)}
      />
      {!props.oneSection && <Actions>
        <button type="button" className="bd-button" disabled={index === 0} onClick={() => apply((d) => ops.moveSection(d, id, -1))}>
          Move up
        </button>
        <button type="button" className="bd-button" disabled={index === page.sections.length - 1} onClick={() => apply((d) => ops.moveSection(d, id, 1))}>
          Move down
        </button>
        <button
          type="button"
          className="bd-button bd-button--danger"
          disabled={page.sections.length === 1}
          onClick={() => {
            apply((d) => ops.removeSection(d, id));
            select({ kind: "page", id: page.id });
          }}
        >
          Remove section
        </button>
      </Actions>}
    </div>
  );
}

/** The field's ID, editable until a published version uses it. Applied on blur or Enter, since half-typed IDs aren't valid. */
function FieldId({ field, locked, apply, select }: { field: Field; locked: boolean; apply: InspectorProps["apply"]; select: InspectorProps["select"] }) {
  const id = useId();
  const [text, setText] = useState(field.id);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setText(field.id);
    setProblem(null);
  }, [field.id]);
  const commit = () => {
    if (text === field.id) return;
    const problem = apply((d) => ops.renameField(d, field.id, text));
    setProblem(problem);
    if (!problem) select({ kind: "field", id: text });
  };
  return (
    <div className="bd-prop">
      <label htmlFor={id} className="bd-label">
        Stored as (ID)
      </label>
      <input
        id={id}
        className="bd-input bd-input--code"
        value={text}
        readOnly={locked}
        spellCheck={false}
        aria-describedby={`${id}-hint${problem ? ` ${id}-problem` : ""}`}
        aria-invalid={problem ? true : undefined}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        }}
      />
      <p className="bd-hint" id={`${id}-hint`}>
        {locked
          ? "Answers are stored under this ID and a published version uses it, so it can't change."
          : "Answers are stored under this ID, and logic refers to it. It locks once the form is published."}
      </p>
      {problem && (
        <p className="bd-problem" id={`${id}-problem`}>
          {problem}
        </p>
      )}
    </div>
  );
}

function FieldInspector(props: InspectorProps & { field: Field }) {
  const { def, field, apply, create, select, publishedIds } = props;
  const id = field.id;
  const loc = ops.locateField(def, id)!;
  const inGroup = loc.groupIndex !== null;
  const section = def.pages[loc.pageIndex]!.sections[loc.sectionIndex]!;
  const siblings = inGroup ? (section.fields[loc.groupIndex!] as Extract<Field, { type: "group" }>).fields : section.fields;
  const locked = publishedIds.has(id);
  const f = field as Record<string, unknown> & Field;
  const set = (key: string) => (v: unknown) => apply((d) => ops.updateField(d, id, { [key]: v }), `${id}.${key}`);
  const issue = (key: string) => at(props, id, key);
  const text = (key: string, label: string, extra: Partial<Parameters<typeof TextProp>[0]> = {}) => (
    <TextProp label={label} value={f[key] as string | undefined} issues={issue(key)} onChange={set(key)} {...extra} />
  );
  const num = (key: string, label: string, extra: Partial<Parameters<typeof NumberProp>[0]> = {}) => (
    <NumberProp label={label} value={f[key] as number | undefined} issues={issue(key)} onChange={set(key)} {...extra} />
  );
  const bool = (key: string, label: string, extra: Partial<Parameters<typeof BoolProp>[0]> = {}) => (
    <BoolProp label={label} value={f[key] as boolean | undefined} issues={issue(key)} onChange={(v) => set(key)(v || undefined)} {...extra} />
  );
  const prefill: Prefill = ("prefill" in field && field.prefill) || {};
  const setPrefill = (patch: Prefill) => {
    const next = Object.fromEntries(Object.entries({ ...prefill, ...patch }).filter(([, v]) => v)) as Prefill;
    // Once locked, it listens to nothing else.
    set("prefill")(next.locked ? { locked: true } : Object.keys(next).length ? next : undefined);
  };
  const lock = (
    <BoolProp
      label="Only from a signed link, and locked"
      hint="For things people shouldn't change, such as a case number. They see it, unless it's hidden, but can't edit it, and an ordinary link can't fill it in. Make signed links on this page, under Prefilled link."
      value={prefill.locked}
      onChange={(v) => setPrefill({ locked: v })}
    />
  );
  const autocomplete = (
    <SelectProp
      label="Fill from the browser's saved details"
      hint="Lets people fill in their own details quickly. Only for questions about the person filling in the form."
      value={f.autocomplete as string | undefined}
      options={[{ value: "", label: "No" }, ...AUTOCOMPLETE_TOKENS.map((t) => ({ value: t, label: t }))]}
      issues={issue("autocomplete")}
      onChange={set("autocomplete")}
    />
  );

  return (
    <div className="bd-inspector">
      <Heading kicker={ops.FIELD_TYPE_LABELS[field.type] + (inGroup ? " in a repeating group" : "")} title={("label" in field && field.label) || "Untitled"} />
      <Problems id={`${id}-own-problems`} issues={issue("")} />
      <Actions>
        <button type="button" className="bd-button" disabled={loc.index === 0 && inGroup} onClick={() => apply((d) => ops.moveField(d, id, -1))}>
          Move up
        </button>
        <button type="button" className="bd-button" disabled={loc.index === siblings.length - 1 && inGroup} onClick={() => apply((d) => ops.moveField(d, id, 1))}>
          Move down
        </button>
        <button type="button" className="bd-button" onClick={() => create((d) => ops.duplicateField(d, id), "field")}>
          Duplicate
        </button>
        <button
          type="button"
          className="bd-button bd-button--danger"
          disabled={inGroup && siblings.length === 1}
          onClick={() => {
            apply((d) => ops.removeField(d, id));
            select({ kind: "section", id: section.id });
          }}
        >
          Remove
        </button>
      </Actions>

      {field.type === "hidden" ? (
        <>
          {text("label", "Name", { hint: "Only the team sees it. Respondents aren't shown this field or what's in it." })}
          {!prefill.locked && (
            <TextProp
              label="Read from the link"
              code
              hint={
                <>
                  The part of the link that fills it in. <code>{field.prefill?.param ?? id}</code> reads <code>/f/my-form?{field.prefill?.param ?? id}=newsletter</code>. Anyone can change a link, so don&apos;t rely on it as proof, and tell people if it says who they are.
                </>
              }
              placeholder={id}
              value={field.prefill?.param}
              issues={issue("prefill")}
              onChange={(v) => setPrefill({ param: v })}
            />
          )}
          {lock}
        </>
      ) : field.type === "content" ? (
        <>
          {text("label", "Heading (optional)")}
          {text("body", "Text", { multiline: true, hint: "Plain text. Leave a blank line between paragraphs. Use {{ question_id }} to show an answer." })}
        </>
      ) : (
        <>
          {text("label", "Question", { hint: "Use {{ question_id }} to show an earlier answer." })}
          {text("description", "Help text", { multiline: true, hint: "Shown under the question. Say what format you need, or why you're asking." })}
        </>
      )}

      <SelectProp<FieldType>
        label="Type"
        hint={locked ? "A published version uses this question. Changing its type usually blocks publishing; add a new question instead." : undefined}
        value={field.type}
        options={ops.typesFor(FIELD_TYPES, inGroup).filter((t) => t === field.type || field.type !== "group").map((t) => ({ value: t, label: ops.FIELD_TYPE_LABELS[t] }))}
        disabled={field.type === "group"}
        onChange={(t) => t && apply((d) => ops.changeFieldType(d, id, t))}
      />

      {"required" in f || (field.type !== "content" && field.type !== "calculated" && field.type !== "hidden") ? (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Answer rules</legend>
          {bool("required", "Always required")}
          {text("requiredIf", "Required only if", { code: true, hint: LOGIC_HINT })}
        </fieldset>
      ) : null}

      <TypeProps field={field} text={text} num={num} bool={bool} set={set} issue={issue} autocomplete={autocomplete} />

      {!inGroup && field.type !== "hidden" && (canPrefill(field) || prefill.locked) && (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Prefill</legend>
          <Problems id={`${id}-prefill-problems`} issues={issue("prefill")} />
          {!prefill.locked && (
            <TextProp
              label="Read from the link"
              code
              hint={
                <>
                  The part of the link that fills this in. <code>{prefill.param ?? id}</code> reads <code>/f/my-form?{prefill.param ?? id}=…</code>. People can still change the answer. Links end up in logs and histories, so keep personal details out of them.
                </>
              }
              value={prefill.param}
              onChange={(v) => setPrefill({ param: v })}
            />
          )}
          {!prefill.locked && (field.type === "text" || field.type === "email") && (
            <SelectProp
              label="Fill in from their account"
              hint="Only for people signed in to Docket. Nobody has to be."
              value={prefill.user}
              options={[
                { value: "", label: "No" },
                { value: "email", label: "Their email address" },
                ...(field.type === "text" ? [{ value: "name" as const, label: "Their name" }] : []),
              ]}
              onChange={(v) => setPrefill({ user: v || undefined })}
            />
          )}
          {lock}
        </fieldset>
      )}

      {field.type === "group" && (
        <AddField label="Add a question to this group" allowGroup={false} onAdd={(type) => create((d) => ops.addField(d, section.id, type, { groupId: id }), "field")} />
      )}

      {field.type !== "hidden" && (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Logic</legend>
          {text("visibleIf", "Show only if", { code: true, hint: LOGIC_HINT })}
          {field.type !== "content" && field.type !== "calculated" && <Validations rules={(f.validations as ValidationRule[] | undefined) ?? []} issues={issue("validations")} onChange={set("validations")} />}
        </fieldset>
      )}

      {!inGroup && field.type !== "hidden" && (
        <SelectProp
          label="Width"
          value={f.width as string | undefined}
          options={[
            { value: "", label: "Full width" },
            { value: "half", label: "Half width (side by side on wide screens)" },
          ]}
          onChange={set("width")}
        />
      )}

      <FieldId field={field} locked={locked} apply={apply} select={select} />

      {!inGroup && <AddField label="Add a question below this one" onAdd={(type) => create((d) => ops.addField(d, section.id, type, { index: loc.index + 1 }), "field")} />}
    </div>
  );
}

type Maker = (key: string, label: string, extra?: Record<string, unknown>) => React.ReactNode;

function TypeProps({
  field,
  text,
  num,
  bool,
  set,
  issue,
  autocomplete,
}: {
  field: Field;
  text: Maker;
  num: Maker;
  bool: Maker;
  set(key: string): (v: unknown) => void;
  issue(key: string): Issue[] | undefined;
  autocomplete: React.ReactNode;
}) {
  switch (field.type) {
    case "text":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Short text</legend>
          {text("placeholder", "Example shown in the box")}
          {num("minLength", "Fewest characters", { step: 1 })}
          {num("maxLength", "Most characters", { step: 1 })}
          {text("pattern", "Must match pattern", { code: true, hint: "A regular expression, e.g. ^[A-Z]{2}[0-9]{6}$" })}
          {text("patternMessage", "Message when it doesn't match")}
          {autocomplete}
        </fieldset>
      );
    case "long_text":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Long text</legend>
          {text("placeholder", "Example shown in the box")}
          {num("minLength", "Fewest characters", { step: 1 })}
          {num("maxLength", "Most characters", { step: 1, hint: "People see a count as they type." })}
          {num("rows", "Box height (lines)", { step: 1 })}
        </fieldset>
      );
    case "number":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Number</legend>
          {num("min", "Smallest")}
          {num("max", "Largest")}
          {num("step", "Steps of")}
          {bool("integer", "Whole numbers only")}
          {text("prefix", "Before the box", { hint: "e.g. $" })}
          {text("suffix", "After the box", { hint: "e.g. kg" })}
        </fieldset>
      );
    case "email":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Email</legend>
          {num("maxLength", "Most characters", { step: 1 })}
          {autocomplete}
        </fieldset>
      );
    case "phone":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Phone</legend>
          {text("defaultCountry", "Country (two letters)", { hint: "e.g. US or GB. For numbers typed without a country code. Exports also have them in the standard form, such as +447700900123." })}
          {bool("strict", "Only accept numbers that work", { hint: "Checked when the form is sent. Otherwise a number that doesn't look right is kept as it was typed." })}
          {autocomplete}
        </fieldset>
      );
    case "date":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Date</legend>
          {text("min", "Earliest", { code: true, hint: "A date like 2027-01-31, or logic such as today()" })}
          {text("max", "Latest", { code: true, hint: "e.g. today() for no future dates" })}
          {autocomplete}
        </fieldset>
      );
    case "time":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Time</legend>
          {text("min", "Earliest", { code: true, hint: "On a 24-hour clock, e.g. 09:00" })}
          {text("max", "Latest", { code: true, hint: "e.g. 17:30" })}
        </fieldset>
      );
    case "rating":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Rating</legend>
          <SelectProp
            label="Shown as"
            value={field.look}
            options={[
              { value: "", label: "Numbers" },
              { value: "stars", label: "Stars" },
            ]}
            onChange={set("look")}
          />
          {field.look !== "stars" && num("min", "Lowest score (0 or 1)", { step: 1, hint: "1 if empty. For “How likely are you to recommend us?”, use 0 to 10." })}
          {num("max", "Highest score", { step: 1, hint: "5 if empty. 10 at most." })}
          {text("lowLabel", "What the lowest means", { hint: "e.g. Not at all likely" })}
          {text("highLabel", "What the highest means", { hint: "e.g. Very likely" })}
        </fieldset>
      );
    case "address":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Address</legend>
          {bool("askCountry", "Ask for the country")}
          {bool("autofill", "Fill from the browser's saved details", { hint: "Only for the address of the person filling in the form." })}
        </fieldset>
      );
    case "signature":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Signature</legend>
          {bool("typedOnly", "Typed name only", { hint: "People always type their name. Tick this to leave out the box for drawing a signature too." })}
        </fieldset>
      );
    case "ranking":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">What to put in order</legend>
          <OptionsEditor options={field.options} issues={issue("options")} onChange={set("options")} />
        </fieldset>
      );
    case "single_choice":
    case "multi_choice":
    case "dropdown":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Choices</legend>
          <OptionsEditor options={field.options} issues={issue("options")} onChange={set("options")} />
          {field.type !== "dropdown" && bool("allowOther", "Offer “Other” with a text box")}
          {field.type === "multi_choice" && num("minSelected", "Choose at least", { step: 1 })}
          {field.type === "multi_choice" && num("maxSelected", "Choose at most", { step: 1 })}
        </fieldset>
      );
    case "checkbox":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Checkbox</legend>
          {text("checkedLabel", "Text beside the box", { hint: "e.g. I agree to the terms. Defaults to the question." })}
        </fieldset>
      );
    case "file":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">File upload</legend>
          <ListProp label="Accepted types" hint="e.g. application/pdf, image/* — leave empty for any type." value={field.accept} issues={issue("accept")} onChange={set("accept")} />
          {num("maxSizeMb", "Largest file (MB)", { hint: "10 MB if empty. 25 MB at most." })}
          {num("maxFiles", "Most files", { step: 1 })}
        </fieldset>
      );
    case "calculated":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Calculation</legend>
          {text("expr", "Formula", { code: true, hint: "e.g. income / household_size, or if(age >= 65, \"Senior\", \"Adult\")" })}
          <SelectProp
            label="Show as"
            value={field.format}
            options={[
              { value: "", label: "As worked out" },
              { value: "number", label: "Number" },
              { value: "currency", label: "Money" },
              { value: "percent", label: "Percentage" },
              { value: "date", label: "Date" },
              { value: "text", label: "Text" },
            ]}
            onChange={set("format")}
          />
          {field.format === "currency" && text("currency", "Currency", { hint: "Three letters, e.g. USD" })}
          <SelectProp
            label="Respondents see it"
            value={field.display}
            options={[
              { value: "", label: "Yes" },
              { value: "hidden", label: "No, only the team does" },
            ]}
            onChange={set("display")}
          />
        </fieldset>
      );
    case "group":
      return (
        <fieldset className="bd-fieldset">
          <legend className="bd-legend">Repeating group</legend>
          {num("minRows", "At least this many", { step: 1 })}
          {num("maxRows", "At most this many", { step: 1 })}
          {text("addLabel", "Add button text", { hint: "e.g. Add another child" })}
          {text("rowLabel", "Each entry's heading", { hint: "e.g. Child {{ child_name }}" })}
        </fieldset>
      );
    default:
      return null;
  }
}

function OptionsEditor({ options, issues, onChange }: { options: Option[]; issues: Issue[] | undefined; onChange(v: Option[]): void }) {
  const update = (i: number, patch: Partial<Option>) => onChange(options.map((o, n) => (n === i ? { ...o, ...patch } : o)));
  const move = (i: number, to: number) => {
    const next = [...options];
    const [o] = next.splice(i, 1);
    next.splice(to, 0, o!);
    onChange(next);
  };
  const nextValue = () => {
    const taken = new Set(options.map((o) => o.value));
    let n = options.length + 1;
    while (taken.has(`option_${n}`)) n++;
    return `option_${n}`;
  };
  return (
    <div className="bd-options">
      <table className="bd-table">
        <caption className="bd-visually-hidden">Options</caption>
        <thead>
          <tr>
            <th scope="col">Shown as</th>
            <th scope="col">Stored as</th>
            <th scope="col">
              <span className="bd-visually-hidden">Arrange</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {options.map((o, i) => (
            <tr key={i}>
              <td>
                <input className="bd-input" aria-label={`Option ${i + 1} text`} value={o.label} onChange={(e) => update(i, { label: e.target.value })} />
              </td>
              <td>
                <input className="bd-input bd-input--code" aria-label={`Option ${i + 1} stored value`} spellCheck={false} value={o.value} onChange={(e) => update(i, { value: e.target.value })} />
              </td>
              <td className="bd-row-actions">
                <button type="button" className="bd-icon" aria-label={`Move option ${i + 1} up`} disabled={i === 0} onClick={() => move(i, i - 1)}>
                  <span aria-hidden="true">↑</span>
                </button>
                <button type="button" className="bd-icon" aria-label={`Move option ${i + 1} down`} disabled={i === options.length - 1} onClick={() => move(i, i + 1)}>
                  <span aria-hidden="true">↓</span>
                </button>
                <button type="button" className="bd-icon" aria-label={`Remove option ${i + 1}`} disabled={options.length === 1} onClick={() => onChange(options.filter((_, n) => n !== i))}>
                  <span aria-hidden="true">×</span>
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="bd-button" onClick={() => onChange([...options, { value: nextValue(), label: `Option ${options.length + 1}` }])}>
        Add option
      </button>
      <Problems id="options-problems" issues={issues} />
    </div>
  );
}

function Validations({ rules, issues, onChange }: { rules: ValidationRule[]; issues: Issue[] | undefined; onChange(v: ValidationRule[] | undefined): void }) {
  const update = (i: number, patch: Partial<ValidationRule>) => onChange(rules.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  return (
    <div className="bd-validations">
      <p className="bd-label">Extra checks</p>
      <p className="bd-hint">Each check must be true, or people see its message. e.g. <code>end &gt;= start</code></p>
      {rules.map((r, i) => (
        <div key={i} className="bd-validation">
          <TextProp label={`Check ${i + 1}`} code value={r.expr} onChange={(v) => update(i, { expr: v })} />
          <TextProp label={`Message for check ${i + 1}`} value={r.message} onChange={(v) => update(i, { message: v })} />
          <button type="button" className="bd-button bd-button--danger" onClick={() => onChange(rules.length > 1 ? rules.filter((_, n) => n !== i) : undefined)}>
            Remove check {i + 1}
          </button>
        </div>
      ))}
      <button type="button" className="bd-button" onClick={() => onChange([...rules, { expr: "true", message: "Check this answer." }])}>
        Add a check
      </button>
      <Problems id="validations-problems" issues={issues} />
    </div>
  );
}
