"use client";

import { FUNCTIONS, toNames } from "@platform/team/formula";
import { canCover, canGroupRows, columnsOf, conditions, COVER_SIZES, CURRENCIES, display, FIELD_TYPE_LABEL, FIELD_TYPES, filterKind, GROUP_ORDERS, groupTotals, hasOptions, isComputed, isFixed, isGroup, kindOf, NAME, needsValue, opLabel, opsFor, PERIODS, readDuration, sourceOf, TABLE_LIMITS, TOTALS, totalsFor, type CoverSize, type FieldType, type Filter, type FilterGroup, type Grouping, type GroupOrder, type Op, type Period, type Sort, type TableField, type Total, type ViewConfig } from "@platform/team/table";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { listColumns, viewQuery, withColumns, withMoved } from "@/lib/view";
import { addField, changeType, deleteField, moveField, updateField } from "./actions";
import type { Person } from "./cell";
import { useLook } from "./use-look";

const NAME_FIELD: TableField = { id: NAME, name: "Name", type: "text" };
type Choices = (id: string) => { id: string; name: string }[] | null;
interface Look {
  databaseId: string;
  fields: TableField[];
  config: ViewConfig;
  viewId: string | null;
  /** The month a calendar shows, to stay on it. */
  at?: string | undefined;
}

/** The conditions in use, in groups where there are any, with a way to take each off and to add more. */
export function Filters({ databaseId, fields, config, viewId, at, people }: Look & { people: Person[] }) {
  const all = [NAME_FIELD, ...fields];
  const router = useRouter();
  const href = (x: Pick<ViewConfig, "filters" | "any">) => `/databases/${databaseId}?${viewQuery({ ...config, ...x }, viewId, at)}`;
  const choices: Choices = (id) => {
    const f = all.find((x) => x.id === id);
    const of = f && sourceOf(f);
    return of && hasOptions(of) ? (of.options ?? []) : of && kindOf(of) === "person" ? [{ id: "me", name: "Me" }, ...people] : null;
  };
  const say = (f: Filter) => {
    const field = all.find((x) => x.id === f.field);
    if (!field) return "";
    const of = sourceOf(field);
    const value = !f.value ? "" : (choices(f.field)?.find((c) => c.id === f.value)?.name ?? (kindOf(of) === "number" ? display(Number(f.value), of, { person: () => "", link: () => undefined }) : f.value));
    return `${field.name} ${opLabel(filterKind(field), f.op)}${value ? ` ${value}` : ""}`;
  };
  const room = conditions(config.filters).length < TABLE_LIMITS.filters;

  /** One group, the whole filter being the outermost. `change` puts another in its place. */
  const show = (group: FilterGroup, deep: number, change: (g: FilterGroup) => string) => (
    <>
      {group.of.length > 1 && (
        <label className="inline">
          Rows that match{" "}
          <select value={group.any ? "any" : "all"} onChange={(e) => router.push(change({ ...group, any: e.target.value === "any" }), { scroll: false })}>
            <option value="all">all of these</option>
            <option value="any">any of these</option>
          </select>
        </label>
      )}
      {group.of.length > 0 && (
        <ul aria-label={deep ? "Filters in this group" : "Filters"}>
          {group.of.map((n, i) => {
            const without = change({ ...group, of: group.of.filter((_, j) => j !== i) });
            return isGroup(n) ? (
              <li key={i} className="filters__group">
                {show(n, deep + 1, (g) => change({ ...group, of: group.of.map((x, j) => (j === i ? g : x)) }))}
                <Link href={without} scroll={false}>
                  Remove group
                </Link>
              </li>
            ) : (
              <li key={i}>
                {say(n)}{" "}
                <Link href={without} aria-label={`Remove filter: ${say(n)}`} scroll={false}>
                  ×
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {room && <AddFilter fields={all} choices={choices} inGroup={deep > 0} canNest={deep < TABLE_LIMITS.nested} onAdd={(f, nest) => router.push(change({ ...group, of: [...group.of, nest ? { any: !group.any, of: [f] } : f] }), { scroll: false })} />}
    </>
  );
  return <div className="filters filters--rows">{show({ any: !!config.any, of: config.filters }, 0, (g) => href({ any: g.any, filters: g.of }))}</div>;
}

function AddFilter({ fields, choices, inGroup, canNest, onAdd }: { fields: TableField[]; choices: Choices; inGroup: boolean; canNest: boolean; onAdd(f: Filter, nest: boolean): void }) {
  const [id, setId] = useState<string>(NAME);
  const field = fields.find((f) => f.id === id) ?? fields[0]!;
  const type = filterKind(field);
  const [op, setOp] = useState<Op>("has");
  const [value, setValue] = useState("");
  const [bad, setBad] = useState(false);
  const list = choices(field.id);
  const time = sourceOf(field).type === "duration";
  const pick = (next: string) => {
    setId(next);
    setOp(opsFor(fields.find((f) => f.id === next)!)[0]!);
    setValue(choices(next)?.[0]?.id ?? "");
    setBad(false);
  };
  return (
    <details className="edit">
      <summary>{inGroup ? "Add to this group" : "Add a filter"}</summary>
      <form
        className="quick"
        onSubmit={(e) => {
          e.preventDefault();
          const minutes = time && needsValue(op) ? readDuration(value) : undefined;
          if (time && needsValue(op) && minutes === undefined) return setBad(true);
          onAdd({ field: field.id, op, value: !needsValue(op) ? undefined : minutes !== undefined ? String(minutes) : value }, (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "group");
          setBad(false);
        }}
      >
        <select aria-label="Field" value={field.id} onChange={(e) => pick(e.target.value)}>
          {fields.filter((f) => !f.broken).map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
        <select aria-label="Condition" value={op} onChange={(e) => setOp(e.target.value as Op)}>
          {opsFor(field).map((o) => (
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
            <input aria-label="Value" aria-invalid={bad || undefined} placeholder={time ? "1h 30m" : undefined} type={type === "date" ? "date" : type === "number" && !time ? "number" : "text"} step="any" required maxLength={type === "text" ? 200 : undefined} value={value} onChange={(e) => setValue(e.target.value)} />
          ))}
        <button>Filter</button>
        {canNest && (
          <button value="group" className="quiet">
            Filter in a new group
          </button>
        )}
        {bad && (
          <p className="form-error" role="alert">
            Write it like 1h 30m, 1:30 or 45m.
          </p>
        )}
      </form>
    </details>
  );
}

/** What the rows are sorted by, first to last. It's the same in every layout. */
export function Sorts({ databaseId, fields, config, viewId, at }: Look) {
  const router = useRouter();
  const all = [NAME_FIELD, ...fields.filter((f) => !f.broken)];
  const { sorts } = config;
  const nameOf = (id: string) => all.find((f) => f.id === id)?.name ?? "";
  const go = (next: Sort[]) => router.push(`/databases/${databaseId}?${viewQuery({ ...config, sorts: next }, viewId, at)}`, { scroll: false });
  const left = all.filter((f) => !sorts.some((x) => x.field === f.id));
  return (
    <details className="edit">
      <summary>{sorts.length ? `Sorted by ${sorts.map((x) => nameOf(x.field)).join(", then ")}` : "Sort"}</summary>
      {sorts.length > 0 && (
        <ol className="sortlist">
          {sorts.map((x, i) => (
            <li key={x.field}>
              <span>{nameOf(x.field)}</span>
              <select aria-label={`Order of ${nameOf(x.field)}`} value={x.desc ? "desc" : "asc"} onChange={(e) => go(sorts.map((y) => (y === x ? { ...y, desc: e.target.value === "desc" } : y)))}>
                <option value="asc">First to last</option>
                <option value="desc">Last to first</option>
              </select>
              {i > 0 && (
                <button type="button" className="quiet" aria-label={`Sort by ${nameOf(x.field)} sooner`} onClick={() => go([...sorts.slice(0, i - 1), x, sorts[i - 1]!, ...sorts.slice(i + 1)])}>
                  Move up
                </button>
              )}
              <button type="button" className="quiet" aria-label={`Stop sorting by ${nameOf(x.field)}`} onClick={() => go(sorts.filter((y) => y !== x))}>
                ×
              </button>
            </li>
          ))}
        </ol>
      )}
      {sorts.length < TABLE_LIMITS.sorts && left.length > 0 && (
        <select aria-label={sorts.length ? "Then sort by" : "Sort by"} value="" onChange={(e) => go([...sorts, { field: e.target.value, desc: false }])}>
          <option value="" disabled>
            {sorts.length ? "Then by…" : "Sort by…"}
          </option>
          {left.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      )}
    </details>
  );
}

/** Which fields a view shows, in what order. It's the view's own: other views stay as they are. */
export function Shown({ databaseId, fields, config: saved, viewId, page }: Look & { page?: number }) {
  const [config, go] = useLook({ databaseId, viewId, page }, saved);
  const [over, setOver] = useState<string | null>(null);
  if (!fields.length) return null;
  const list = columnsOf(fields, config);
  const hidden = list.filter((c) => c.hidden).length;
  const set = (next: ViewConfig) => go(next, { stay: true });
  const show = (id: string, on: boolean) =>
    set(
      withColumns(
        config,
        fields,
        listColumns(config, fields).map(({ hidden: was, ...c }) => ((c.id === id ? !on : was) ? { ...c, hidden: true } : c)),
      ),
    );
  return (
    <details className="edit">
      <summary>{hidden ? `Fields: ${hidden} of ${fields.length} hidden` : "Fields shown"}</summary>
      <ol className="sortlist fieldlist">
        {list.map(({ field: f, hidden: off }, i) => (
          <li
            key={f.id}
            draggable
            className={over === f.id ? "is-over" : undefined}
            onDragStart={(e) => e.dataTransfer.setData("text/x-field", f.id)}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("text/x-field")) return;
              e.preventDefault();
              setOver(f.id);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              set(withMoved(config, fields, e.dataTransfer.getData("text/x-field"), f.id));
            }}
          >
            <label className="check">
              <input type="checkbox" checked={!off} onChange={(e) => show(f.id, e.target.checked)} />
              {f.name}
            </label>
            <button type="button" className="quiet" aria-disabled={i === 0 || undefined} aria-label={`Move ${f.name} up`} onClick={() => i > 0 && set(withMoved(config, fields, f.id, list[i - 1]!.field.id))}>
              ↑
            </button>
            <button type="button" className="quiet" aria-disabled={i === list.length - 1 || undefined} aria-label={`Move ${f.name} down`} onClick={() => i < list.length - 1 && set(withMoved(config, fields, f.id, list[i + 1]!.field.id))}>
              ↓
            </button>
          </li>
        ))}
      </ol>
      <div className="inline">
        <label className="check">
          <input type="checkbox" checked={!config.hideNew} onChange={(e) => set(withColumns(config, fields, listColumns(config, fields), { hideNew: !e.target.checked }))} />
          Show fields that are added later
        </label>
        {config.layout === "table" && (
          <label className="check">
            <input type="checkbox" checked={!!config.freeze} onChange={(e) => set({ ...config, freeze: e.target.checked || undefined })} />
            Keep names in sight when scrolling sideways
          </label>
        )}
        {config.columns && (
          <button type="button" className="quiet" onClick={() => set(withColumns(config, fields, [], { hideNew: false }))}>
            Show all, as in the database
          </button>
        )}
      </div>
    </details>
  );
}

/** Puts a table's rows in groups, and says something about each. */
export function Groups({ databaseId, fields, config: saved, viewId }: Look) {
  const [config, go] = useLook({ databaseId, viewId }, saved);
  const g = config.group;
  const able = fields.filter(canGroupRows);
  if (!able.length) return null;
  const by = fields.find((f) => f.id === g?.field);
  const set = (x: Partial<Grouping>) => go({ ...config, group: { ...g!, ...x } });
  const totals = Object.entries(g?.totals ?? {}).flatMap(([id, how]) => {
    const f = fields.find((x) => x.id === id);
    return f ? [{ f, how }] : [];
  });
  const left = fields.filter((f) => !f.broken && groupTotals(f).length > 0 && !g?.totals?.[f.id]);
  return (
    <details className="edit">
      <summary>{by ? `In groups by ${by.name}` : "Group"}</summary>
      <div className="quick grouping">
        <label>
          Group by{" "}
          {/* What's folded away and when a period starts only mean something for the field they were chosen for. */}
          <select value={g?.field ?? ""} onChange={(e) => go({ ...config, group: e.target.value ? { field: e.target.value, order: g?.order, hideEmpty: g?.hideEmpty, totals: g?.totals } : undefined })}>
            <option value="">Nothing</option>
            {able.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        {g && by && kindOf(by) === "date" && (
          <label>
            Each{" "}
            <select value={g.per ?? "month"} onChange={(e) => set({ per: e.target.value as Period, closed: undefined })}>
              {Object.entries(PERIODS).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {g && (
          <>
            <label>
              Order{" "}
              <select value={g.order ?? "up"} onChange={(e) => set({ order: e.target.value as GroupOrder })}>
                {Object.entries(GROUP_ORDERS).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={!g.hideEmpty} onChange={(e) => set({ hideEmpty: !e.target.checked || undefined })} />
              Show empty groups
            </label>
            {!!g.closed?.length && (
              <button type="button" className="quiet" onClick={() => set({ closed: undefined })}>
                Open all
              </button>
            )}
          </>
        )}
      </div>
      {g && totals.length > 0 && (
        <ul className="sortlist">
          {totals.map(({ f, how }) => (
            <li key={f.id}>
              <span>{f.name}</span>
              <select aria-label={`What to work out of ${f.name}`} value={how} onChange={(e) => set({ totals: { ...g.totals, [f.id]: e.target.value as Total } })}>
                {groupTotals(f).map((h) => (
                  <option key={h} value={h}>
                    {TOTALS[h]}
                  </option>
                ))}
              </select>
              <button type="button" className="quiet" aria-label={`Stop working out ${f.name}`} onClick={() => set({ totals: Object.fromEntries(Object.entries(g.totals ?? {}).filter(([id]) => id !== f.id)) as Record<string, Total> })}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {g && left.length > 0 && (
        <select aria-label="Work something out for each group" value="" onChange={(e) => set({ totals: { ...g.totals, [e.target.value]: groupTotals(left.find((f) => f.id === e.target.value)!)[0]! } })}>
          <option value="" disabled>
            Total a field…
          </option>
          {left.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      )}
    </details>
  );
}

/** What picture a gallery's cards have, and how big they are. */
export function Pictures({ databaseId, fields, config: saved, viewId }: Look) {
  const [config, go] = useLook({ databaseId, viewId }, saved);
  const able = fields.filter(canCover);
  return (
    <div className="quick grouping">
      <label>
        Picture{" "}
        <select value={config.cover ?? ""} onChange={(e) => go({ ...config, cover: e.target.value || undefined })}>
          <option value="">None</option>
          {able.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Cards{" "}
        <select value={config.size ?? "medium"} onChange={(e) => go({ ...config, size: e.target.value as CoverSize })}>
          {Object.entries(COVER_SIZES).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {!able.length && <p className="note">For pictures, add a field for files or web addresses.</p>}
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

/** For each database this one's rows are linked to, its fields that can be totalled. */
type Targets = Record<string, TableField[]>;

function FormulaInput({ fields, field }: { fields: TableField[]; /** The one being changed. */ field?: TableField | undefined }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const formula = field?.formula;
  return (
    <>
      <label>
        Formula
        <textarea ref={box} name="formula" rows={3} required maxLength={1000} defaultValue={formula === undefined ? "" : toNames(formula, fields)} spellCheck={false} className="formula" placeholder={'if([Price] > 100, "Ask first", "Fine")'} />
      </label>
      <p className="inline" role="group" aria-label="Put a field in the formula">
        {[{ id: NAME, name: "Name" }, ...fields.filter((f) => f.id !== field?.id && !f.broken)].map((f) => (
          <button
            key={f.id}
            type="button"
            className="quiet"
            onClick={() => {
              const at = box.current!;
              at.setRangeText(toNames(`[${f.id}]`, fields), at.selectionStart, at.selectionEnd, "end");
              at.focus();
            }}
          >
            {f.name}
          </button>
        ))}
      </p>
      <details className="edit">
        <summary>What a formula can do</summary>
        <p className="note">
          Field names go in [square brackets] and text in &quot;quotes&quot;. Use + - * / to calculate, &amp; to join text, and = &lt;&gt; &lt; &gt; &lt;= &gt;= to compare. A date plus a number is that many days later. Anything worked out from an empty field is empty.
        </p>
        <dl className="formula__help">
          {Object.values(FUNCTIONS).map((f) => (
            <div key={f.use}>
              <dt>
                <code>{f.use}</code>
              </dt>
              <dd>{f.does}</dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}

function TotalInputs({ fields, targets, total }: { fields: TableField[]; targets: Targets; total?: TableField["total"] }) {
  const linked = fields.filter((f) => f.relation && targets[f.relation.database]);
  const [via, setVia] = useState(total?.via ?? linked[0]?.id ?? "");
  const there = targets[linked.find((f) => f.id === via)?.relation?.database ?? ""] ?? [];
  const [of, setOf] = useState(total?.of ?? "");
  const source: Pick<TableField, "type"> | undefined = of === NAME ? { type: "text" } : there.find((f) => f.id === of);
  // What it totals now stays chosen, even when it can't be reached or has become another kind. Saving a new name mustn't change it.
  const lost = !!total && !linked.some((f) => f.id === total.via);
  const mine = !!total?.of && total.of === of && total.via === via;
  const hows = [...new Set([...(mine ? [total.how] : []), ...(source ? totalsFor(source) : [])])];
  if (!linked.length && !total) return <p className="note">There&apos;s nothing to total yet. Add a field for rows of a database first.</p>;
  return (
    <div className="fields__row">
      <label>
        Linked rows
        <select
          name="via"
          value={via}
          onChange={(e) => {
            setVia(e.target.value);
            setOf("");
          }}
        >
          {lost && <option value={total.via}>{fields.find((f) => f.id === total.via)?.name ?? "A deleted field"} (can&apos;t be reached)</option>}
          {linked.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        What to total
        <select name="of" value={of} onChange={(e) => setOf(e.target.value)}>
          <option value="">{TOTALS.count}</option>
          <option value={NAME}>Name</option>
          {mine && !source && <option value={of}>What it totals now (can&apos;t be reached)</option>}
          {there.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      {hows.length > 0 && (
        <label>
          How
          <select name="how" key={`${via} ${of}`} defaultValue={mine ? total.how : undefined}>
            {hows.map((h) => (
              <option key={h} value={h}>
                {TOTALS[h]}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/** Which linked rows to show something of, and what. */
function LookupInputs({ fields, targets, lookup }: { fields: TableField[]; targets: Targets; lookup?: TableField["lookup"] | undefined }) {
  const linked = fields.filter((f) => f.relation && targets[f.relation.database]);
  const [via, setVia] = useState(lookup?.via ?? linked[0]?.id ?? "");
  const there = targets[linked.find((f) => f.id === via)?.relation?.database ?? ""] ?? [];
  const mine = lookup?.via === via ? lookup.of : undefined;
  if (!linked.length && !lookup) return <p className="note">There&apos;s nothing to show yet. Add a field for rows of a database first.</p>;
  return (
    <div className="fields__row">
      <label>
        Linked rows
        <select name="lookupVia" value={via} onChange={(e) => setVia(e.target.value)}>
          {lookup && !linked.some((f) => f.id === lookup.via) && <option value={lookup.via}>{fields.find((f) => f.id === lookup.via)?.name ?? "A deleted field"} (can&apos;t be reached)</option>}
          {linked.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        What to show of them
        <select name="lookupOf" key={via} required defaultValue={mine ?? ""}>
          <option value="" disabled>
            Choose a field
          </option>
          {mine && mine !== NAME && !there.some((f) => f.id === mine) && <option value={mine}>What it shows now (can&apos;t be reached)</option>}
          <option value={NAME}>Name</option>
          {there.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/** Money or a percentage. Only how it looks: the number stays what it is. */
function FormatInput({ format }: { format?: string | undefined }) {
  return (
    <label>
      Show numbers as
      <select name="format" defaultValue={format ?? ""}>
        <option value="">Plain numbers</option>
        <option value="percent">Percentages, so 25 is 25%</option>
        {CURRENCIES.map((c) => (
          <option key={c} value={c}>
            Money, {c}
          </option>
        ))}
      </select>
    </label>
  );
}
const Description = ({ text }: { text?: string | undefined }) => (
  <label>
    What it&apos;s for (optional)
    <textarea name="description" rows={2} maxLength={TABLE_LIMITS.description} defaultValue={text ?? ""} />
  </label>
);

export function NewField({ databaseId, isPrivate, databases, fields, targets }: { databaseId: string; isPrivate: boolean; databases: { id: string; name: string }[]; fields: TableField[]; targets: Targets }) {
  const [type, setType] = useState<string>("text");
  /** What was chosen for a total that couldn't be added, to start from again. */
  const [tried, setTried] = useState<TableField["total"]>();
  const [looked, setLooked] = useState<TableField["lookup"]>();
  return (
    <ActionForm
      action={async (data) => {
        const result = await addField(databaseId, data);
        // The list of choices has to be back before the form puts what was typed into it.
        flushSync(() => {
          setTried(result.error && data.has("via") ? { via: String(data.get("via")), of: String(data.get("of")) || undefined, how: (data.get("how") ?? "count") as Total } : undefined);
          setLooked(result.error && data.has("lookupVia") ? { via: String(data.get("lookupVia")), of: String(data.get("lookupOf") ?? "") } : undefined);
          if (result.error) setType((now) => (now === "text" ? String(data.get("type")) : now));
        });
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
          <p className="note">That database gets a field too, which shows the same links from its side.{isPrivate && " If that one is open to everyone, they see the field’s name, but not the rows. It’s called “Linked rows” unless you name it."}</p>
        </div>
      )}
      {type === "formula" && <FormulaInput fields={fields} />}
      {type === "total" && <TotalInputs fields={fields} targets={targets} total={tried} />}
      {type === "lookup" && <LookupInputs fields={fields} targets={targets} lookup={looked} />}
      {(type === "number" || type === "formula") && <FormatInput />}
      <Description />
      <button>Add field</button>
    </ActionForm>
  );
}

export function EditField({ databaseId, field, fields, targets, pairedWith, filled, first, last }: { databaseId: string; field: TableField; fields: TableField[]; targets: Targets; /** The name of the database its rows are in. */ pairedWith?: string | undefined; filled: number; first: boolean; last: boolean }) {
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
          {field.type === "formula" && <FormulaInput fields={fields} field={field} />}
          {field.type === "total" && <TotalInputs fields={fields} targets={targets} total={field.total} />}
          {field.type === "lookup" && <LookupInputs fields={fields} targets={targets} lookup={field.lookup} />}
          {(field.type === "number" || field.type === "formula") && <FormatInput format={field.format} />}
          <Description text={field.description} />
          <button>Save</button>
        </ActionForm>
        {field.broken && <p className="form-error">It can&apos;t be worked out. {field.broken}</p>}
        {!isFixed(field.type) && <ChangeType databaseId={databaseId} field={field} />}
        {field.closed && <p className="note">Its rows are in someone&apos;s private database. Only they can link rows here, or delete this field.</p>}
        {field.relation && !field.closed && (
          <p className="note">
            Linked with a field in <Link href={`/databases/${field.relation.database}`}>{pairedWith ?? "a database in the trash"}</Link>. Deleting one deletes both.
          </p>
        )}
        <p className="inline">
          {!first && <ActionButton action={moveField.bind(null, databaseId, field.id, -1)}>Move left</ActionButton>}
          {!last && <ActionButton action={moveField.bind(null, databaseId, field.id, 1)}>Move right</ActionButton>}
          {!field.closed && <ActionButton action={deleteField.bind(null, databaseId, field.id)} className="quiet danger" confirm={field.relation ? `Delete “${field.name}”, its other half in ${pairedWith ? `“${pairedWith}”` : "the other database"}, and every link between their rows? The rows stay. This can't be undone.` : isComputed(field.type) ? `Delete “${field.name}”? What it's worked out from stays.` : filled ? `Delete “${field.name}” and what's in it, in ${rows}? This can't be undone.` : `Delete “${field.name}”? It's empty.`}>
            Delete field
          </ActionButton>}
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
