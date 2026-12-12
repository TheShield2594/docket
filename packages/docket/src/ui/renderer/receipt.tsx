import type { FormState, PreparedForm, RowRef } from "../../engine/evaluate";
import type { Field, GroupField } from "../../schema/fields";
import { OTHER_OPTION_VALUE, otherTextKey } from "../../schema/ids";
import type { FileRef, ResponseData, Row } from "../../schema/response";
import { formatCalculated } from "./format";

const NOT_ANSWERED = "Not answered";

/** One answer as people read it: option labels instead of stored values, file names, Yes/No. */
export function answerText(field: Field, holder: Record<string, unknown>): string {
  const value = holder[field.id];
  if (value === undefined || value === null || value === "") return NOT_ANSWERED;
  const optionLabel = (v: unknown) => {
    if (v === OTHER_OPTION_VALUE) {
      const other = holder[otherTextKey(field.id)];
      return typeof other === "string" && other ? `Other: ${other}` : "Other";
    }
    const options = "options" in field ? field.options : [];
    return options.find((o) => o.value === v)?.label ?? String(v);
  };
  switch (field.type) {
    case "single_choice":
    case "dropdown":
      return optionLabel(value);
    case "multi_choice":
      return Array.isArray(value) && value.length ? value.map(optionLabel).join(", ") : NOT_ANSWERED;
    case "checkbox":
      return value === true ? (field.checkedLabel ?? "Yes") : "No";
    case "file":
      return Array.isArray(value) && value.length ? (value as FileRef[]).map((f) => f.name).join(", ") : NOT_ANSWERED;
    case "calculated":
      return formatCalculated(field, value);
    case "number": {
      const n = typeof value === "number" ? new Intl.NumberFormat("en").format(value) : String(value);
      return `${field.prefix ?? ""}${n}${field.suffix ? ` ${field.suffix}` : ""}`;
    }
    case "date": {
      const d = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
      return d && !Number.isNaN(d.getTime()) ? new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" }).format(d) : String(value);
    }
    default:
      return Array.isArray(value) ? value.join(", ") : String(value);
  }
}

/** Fields that belong on a receipt: everything answerable, and calculated values that are shown. */
const listed = (f: Field) => f.type !== "content" && f.type !== "group" && !(f.type === "calculated" && f.display === "hidden");

/**
 * The answers as sent, for the confirmation page's printable copy. Uses the
 * evaluated state, so hidden questions are left out just as they are when saved.
 */
export function AnswerList({ prepared, state }: { prepared: PreparedForm; state: FormState }) {
  const data: ResponseData = state.data;
  const sections = prepared.definition.pages
    .filter((p) => state.pages[p.id]?.visible)
    .flatMap((p) => p.sections.filter((s) => state.sections[s.id]?.visible));

  return (
    <div className="dk-receipt">
      {sections.map((s) => {
        const fields = s.fields.filter((f) => state.fields[f.id]?.visible && (f.type === "group" || listed(f)));
        if (!fields.length) return null;
        return (
          <section key={s.id} className="dk-receipt__section">
            {s.title && <h3 className="dk-receipt__heading">{state.render(s.title)}</h3>}
            <dl className="dk-receipt__list">
              {fields.map((f) => (f.type === "group" ? <GroupAnswers key={f.id} group={f} state={state} data={data} /> : <Answer key={f.id} field={f} holder={data} state={state} />))}
            </dl>
          </section>
        );
      })}
    </div>
  );
}

function Answer({ field, holder, state, at }: { field: Field; holder: Record<string, unknown>; state: FormState; at?: RowRef }) {
  const label = "label" in field && field.label ? state.render(field.label, at) : field.id;
  return (
    <div className="dk-receipt__item">
      <dt>{label}</dt>
      <dd>{answerText(field, holder)}</dd>
    </div>
  );
}

function GroupAnswers({ group, state, data }: { group: GroupField; state: FormState; data: ResponseData }) {
  const rows = (data[group.id] ?? []) as Row[];
  return (
    <div className="dk-receipt__item dk-receipt__item--group">
      <dt>{state.render(group.label)}</dt>
      <dd>
        {rows.length === 0
          ? NOT_ANSWERED
          : rows.map((row, rowIndex) => {
              const at = { group: group.id, rowIndex };
              const name = group.rowLabel ? state.render(group.rowLabel, at) : `${group.label} ${rowIndex + 1}`;
              const fields = group.fields.filter((f) => listed(f) && state.rows[group.id]?.[rowIndex]?.fields[f.id]?.visible);
              return (
                <div key={row._rowId} className="dk-receipt__row">
                  <p className="dk-receipt__row-name">{name}</p>
                  <dl className="dk-receipt__list">
                    {fields.map((f) => (
                      <Answer key={f.id} field={f} holder={row} state={state} at={at} />
                    ))}
                  </dl>
                </div>
              );
            })}
      </dd>
    </div>
  );
}
