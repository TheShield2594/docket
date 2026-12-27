"use client";

import { FIELD_TYPE_LABEL, FIELD_TYPES, hasOptions, isFixed, NAME, needsValue, opLabel, OPS_FOR, type FieldType, type Filter, type Op, type TableField, type ViewConfig } from "@platform/team/table";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { viewQuery } from "@/lib/view";
import { addField, changeType, deleteField, moveField, updateField } from "./actions";
import type { Person } from "./cell";

const typeOf = (fields: TableField[], id: string): FieldType => fields.find((f) => f.id === id)?.type ?? "text";

/** The filters in use, each with a way to take it off, and one more to add. */
export function Filters({ databaseId, fields, config, viewId, people }: { databaseId: string; fields: TableField[]; config: ViewConfig; viewId: string | null; people: Person[] }) {
  const router = useRouter();
  const [field, setField] = useState<string>(NAME);
  const type = typeOf(fields, field);
  const [op, setOp] = useState<Op>("has");
  const [value, setValue] = useState("");
  const href = (filters: Filter[]) => `/databases/${databaseId}?${viewQuery({ ...config, filters }, viewId)}`;
  const nameOf = (id: string) => (id === NAME ? "Name" : fields.find((f) => f.id === id)?.name);
  const choices = (id: string): { id: string; name: string }[] | null => {
    const f = fields.find((x) => x.id === id);
    return f && hasOptions(f) ? (f.options ?? []) : f?.type === "person" ? [{ id: "me", name: "Me" }, ...people] : null;
  };
  const list = choices(field);
  const pick = (id: string) => {
    setField(id);
    setOp(OPS_FOR[typeOf(fields, id)][0]!);
    setValue(choices(id)?.[0]?.id ?? "");
  };
  return (
    <div className="filters">
      {config.filters.length > 0 && (
        <ul aria-label="Filters">
          {config.filters.map((f, i) => {
            const say = `${nameOf(f.field)} ${opLabel(typeOf(fields, f.field), f.op)}${f.value ? ` ${choices(f.field)?.find((c) => c.id === f.value)?.name ?? f.value}` : ""}`;
            return (
              <li key={i}>
                {say}{" "}
                <Link href={href(config.filters.filter((_, j) => j !== i))} aria-label={`Remove filter: ${say}`} scroll={false}>
                  ×
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <details className="edit">
        <summary>Add a filter</summary>
        <form
          className="quick"
          onSubmit={(e) => {
            e.preventDefault();
            router.push(href([...config.filters, { field, op, value: needsValue(op) ? value : undefined }]), { scroll: false });
          }}
        >
          <select aria-label="Field" value={field} onChange={(e) => pick(e.target.value)}>
            <option value={NAME}>Name</option>
            {fields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <select aria-label="Condition" value={op} onChange={(e) => setOp(e.target.value as Op)}>
            {OPS_FOR[type].map((o) => (
              <option key={o} value={o}>
                {opLabel(type, o)}
              </option>
            ))}
          </select>
          {needsValue(op) &&
            (list ? (
              <select aria-label="Value" value={value} required onChange={(e) => setValue(e.target.value)}>
                {list.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <input aria-label="Value" type={type === "date" ? "date" : type === "number" ? "number" : "text"} step="any" required maxLength={type === "text" ? 200 : undefined} value={value} onChange={(e) => setValue(e.target.value)} />
            ))}
          <button>Filter</button>
        </form>
      </details>
    </div>
  );
}

/** Which dates place the rows of a calendar or a timeline. */
export function Dates({ databaseId, fields, config, viewId, at }: { databaseId: string; fields: TableField[]; config: ViewConfig; viewId: string | null; at: string }) {
  const router = useRouter();
  const dates = fields.filter((f) => f.type === "date");
  const go = (x: Partial<ViewConfig>) => {
    const q = viewQuery({ ...config, ...x }, viewId);
    q.set("at", at);
    router.push(`/databases/${databaseId}?${q}`, { scroll: false });
  };
  const options = (some: TableField[]) =>
    some.map((f) => (
      <option key={f.id} value={f.id}>
        {f.name}
      </option>
    ));
  return (
    <div className="quick dates">
      <label>
        From{" "}
        <select value={config.dateBy} onChange={(e) => go({ dateBy: e.target.value, endBy: e.target.value === config.endBy ? undefined : config.endBy })}>
          {options(dates)}
        </select>
      </label>
      {dates.length > 1 && (
        <label>
          To{" "}
          <select value={config.endBy ?? ""} onChange={(e) => go({ endBy: e.target.value || undefined })}>
            <option value="">The same day</option>
            {options(dates.filter((f) => f.id !== config.dateBy))}
          </select>
        </label>
      )}
    </div>
  );
}

const typeOptions = (types: readonly FieldType[]) =>
  types.map((t) => (
    <option key={t} value={t}>
      {FIELD_TYPE_LABEL[t]}
    </option>
  ));

export function NewField({ databaseId, databases }: { databaseId: string; databases: { id: string; name: string }[] }) {
  const [type, setType] = useState<string>("text");
  return (
    <ActionForm
      action={async (data) => {
        const result = await addField(databaseId, data);
        // The list of choices has to be back before the form puts what was typed into it.
        if (result.error) flushSync(() => setType((now) => (now === "text" ? String(data.get("type")) : now)));
        return result;
      }}
      reset
      onReset={() => setType("text")}
      className="fields"
    >
      <div className="fields__row">
        <label>
          Name
          <input name="name" required maxLength={80} autoComplete="off" />
        </label>
        <label>
          Kind
          <select name="type" value={type} onChange={(e) => setType(e.target.value)}>
            {typeOptions(FIELD_TYPES)}
          </select>
        </label>
      </div>
      {(type === "choice" || type === "choices") && (
        <label>
          Choices, one a line
          <textarea name="options" rows={4} />
        </label>
      )}
      {type === "rows" && (
        <div className="fields__row">
          <label>
            Rows of
            <select name="database" required defaultValue="">
              <option value="" disabled>
                Choose a database
              </option>
              {databases.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id === databaseId ? `${d.name} (this one)` : d.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Name of the field there (optional)
            <input name="pairName" maxLength={80} autoComplete="off" />
          </label>
          <p className="note">That database gets a field too, which shows the same links from its side.</p>
        </div>
      )}
      <button>Add field</button>
    </ActionForm>
  );
}

export function EditField({ databaseId, field, pairedWith, filled, first, last }: { databaseId: string; field: TableField; /** The name of the database its rows are in. */ pairedWith?: string | undefined; filled: number; first: boolean; last: boolean }) {
  const rows = filled === 1 ? "1 row" : `${filled} rows`;
  return (
    <details className="edit">
      <summary>
        {field.name} <span className="kind">{FIELD_TYPE_LABEL[field.type].toLowerCase()}</span>
      </summary>
      <div className="fields">
        <ActionForm action={updateField.bind(null, databaseId, field.id)} className="fields" key={JSON.stringify(field)}>
          <label>
            Name
            <input name="name" required maxLength={80} defaultValue={field.name} autoComplete="off" />
          </label>
          {hasOptions(field) && (
            <>
              {field.options!.length > 0 && (
                <fieldset>
                  <legend>Choices. Empty one to remove it.</legend>
                  {field.options!.map((o) => (
                    <span key={o.id}>
                      <input type="hidden" name="optionId" value={o.id} />
                      <input name="option" maxLength={80} defaultValue={o.name} aria-label={`Choice: ${o.name}`} autoComplete="off" />
                    </span>
                  ))}
                </fieldset>
              )}
              <label>
                New choices, one a line
                <textarea name="add" rows={2} />
              </label>
            </>
          )}
          <button>Save</button>
        </ActionForm>
        {!isFixed(field.type) && <ChangeType databaseId={databaseId} field={field} />}
        {field.relation && (
          <p className="note">
            Linked with a field in <Link href={`/databases/${field.relation.database}`}>{pairedWith ?? "a database in the trash"}</Link>. Deleting one deletes both.
          </p>
        )}
        <p className="inline">
          {!first && <ActionButton action={moveField.bind(null, databaseId, field.id, -1)}>Move left</ActionButton>}
          {!last && <ActionButton action={moveField.bind(null, databaseId, field.id, 1)}>Move right</ActionButton>}
          <ActionButton action={deleteField.bind(null, databaseId, field.id)} className="quiet danger" confirm={field.relation ? `Delete “${field.name}”, its other half in ${pairedWith ? `“${pairedWith}”` : "the other database"}, and every link between their rows? The rows stay. This can't be undone.` : filled ? `Delete “${field.name}” and what's in it, in ${rows}? This can't be undone.` : `Delete “${field.name}”? It's empty.`}>
            Delete field
          </ActionButton>
        </p>
      </div>
    </details>
  );
}

/** Says what would happen to values that don't fit before doing it. */
function ChangeType({ databaseId, field }: { databaseId: string; field: TableField }) {
  const [pending, start] = useTransition();
  const [to, setTo] = useState<string>(field.type);
  const [state, setState] = useState<Awaited<ReturnType<typeof changeType>>>({});
  const go = (confirmed?: string) =>
    start(async () => {
      try {
        setState(await changeType(databaseId, field.id, to, confirmed));
      } catch {
        setState({ error: "Couldn't reach the server. Check your connection and try again." });
      }
    });
  return (
    <form
      className="quick"
      onSubmit={(e) => {
        e.preventDefault();
        go(state.ask?.confirm);
      }}
    >
      <label className="inline">
        Kind
        <select
          value={to}
          disabled={pending}
          onChange={(e) => {
            setTo(e.target.value);
            setState({});
          }}
        >
          {typeOptions(FIELD_TYPES.filter((t) => !isFixed(t)))}
        </select>
      </label>
      <button disabled={pending || to === field.type}>{state.ask ? "Change it and keep the old values" : "Change kind"}</button>
      <p className="note" role="status">
        {state.ask && `${state.ask.kept} of ${state.ask.filled} values can't become this kind exactly. What they were will be kept in a new text field, “${state.ask.keptAs}”.`}
      </p>
      {state.error && (
        <p className="form-error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
