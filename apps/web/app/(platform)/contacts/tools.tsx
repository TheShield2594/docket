"use client";

import { cleanCrmView, CRM_SORTS, crmViewQuery, FOLLOW_UPS, isNarrowed, sameCrmView, type CrmField, type CrmKind, type CrmView } from "@platform/team/crm";
import { CONTACT_STAGE_LABEL, CONTACT_STAGES } from "@platform/team/model";
import type { CrmChange, CrmSeveral } from "@platform/team/server";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { changeSeveral, removeCrmView, saveCrmView } from "./crm-actions";

export interface SavedCrmView {
  id: string;
  name: string;
  config: CrmView;
  canRemove: boolean;
}
const options = (all: Record<string, string>) =>
  Object.entries(all).map(([k, label]) => (
    <option key={k} value={k}>
      {label}
    </option>
  ));

/** What's shown and in what order. It all lives in the address, so a view can be linked to, and saved under a name. */
export function CrmFilters({ kind, home, view, saved, fields, tags, people, canEdit, placeholder }: { kind: CrmKind; home: string; view: CrmView; saved: SavedCrmView | undefined; fields: CrmField[]; tags: string[]; people: { id: string; name: string }[]; canEdit: boolean; placeholder: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // What was asked for last, which may not be on the page yet, so choosing two things quickly keeps both.
  const latest = useRef(view);
  useEffect(() => {
    latest.current = view;
  }, [view]);
  const go = (change: Partial<Record<keyof CrmView, unknown>>) => {
    latest.current = cleanCrmView({ ...latest.current, ...change });
    start(() => router.push(`${home}?${crmViewQuery(latest.current, saved?.id)}`, { scroll: false }));
  };
  const pick = (label: string, value: string | undefined, change: (v: string) => void, children: ReactNode) => (
    <label key={label}>
      {label}
      <select value={value ?? ""} onChange={(e) => change(e.target.value)}>
        {children}
      </select>
    </label>
  );
  const byField = (id: string, v: string) => go({ fields: { ...latest.current.fields, [id]: v } });
  const gone = view.tag && !tags.some((t) => t.toLowerCase() === view.tag!.toLowerCase());
  const { company, ...rest } = CRM_SORTS;
  return (
    <section className="filters" aria-label="Filter and sort" aria-busy={pending}>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: new FormData(e.currentTarget).get("q") });
        }}
      >
        <label>
          Search
          <input type="search" name="q" defaultValue={view.q} key={view.q} placeholder={placeholder} />
        </label>
      </form>
      {pick("Stage", view.stage, (v) => go({ stage: v }), <><option value="">Any</option>{CONTACT_STAGES.map((s) => <option key={s} value={s}>{CONTACT_STAGE_LABEL[s]}</option>)}</>)}
      {(tags.length > 0 || view.tag) && pick("Tag", view.tag && (tags.find((t) => t.toLowerCase() === view.tag!.toLowerCase()) ?? view.tag), (v) => go({ tag: v }), <><option value="">Any</option>{gone && <option>{view.tag}</option>}{tags.map((t) => <option key={t}>{t}</option>)}</>)}
      {pick("Looked after by", view.owner, (v) => go({ owner: v }), <><option value="">Anyone</option><option value="me">Me</option><option value="none">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</>)}
      {pick("Follow-up", view.followUp, (v) => go({ followUp: v }), <><option value="">Any</option>{options(FOLLOW_UPS)}</>)}
      {fields.map((f) =>
        f.type === "choice" || f.type === "check" ? (
          pick(f.name, view.fields[f.id], (v) => byField(f.id, v), <><option value="">Any</option>{f.type === "check" ? options({ yes: "Yes", no: "No" }) : f.options.map((o) => <option key={o}>{o}</option>)}</>)
        ) : view.fields[f.id] !== undefined ? (
          <button key={f.id} type="button" className="quiet" onClick={() => byField(f.id, "")} aria-label={`Stop filtering by ${f.name}`}>
            {f.name}: {view.fields[f.id]} ×
          </button>
        ) : null,
      )}
      {fields.some((f) => f.type !== "choice" && f.type !== "check") && (
        <details className="pop">
          <summary>More filters</summary>
          <form
            className="pop__body fields"
            onSubmit={(e) => {
              e.preventDefault();
              go({ fields: { ...latest.current.fields, ...Object.fromEntries(new FormData(e.currentTarget)) } });
            }}
          >
            {fields.filter((f) => f.type !== "choice" && f.type !== "check").map((f) => (
              <label key={f.id}>
                {f.name} {f.type === "text" || f.type === "url" ? "has" : "is"}
                <input name={f.id} type={f.type === "date" ? "date" : "text"} defaultValue={view.fields[f.id]} key={view.fields[f.id]} maxLength={200} />
              </label>
            ))}
            <button>Filter</button>
          </form>
        </details>
      )}
      {pick("Sort by", view.sort, (v) => go({ sort: v }), <>{options(kind === "contact" ? { name: CRM_SORTS.name, company, updated: CRM_SORTS.updated, added: CRM_SORTS.added, followUp: CRM_SORTS.followUp } : rest)}{fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</>)}
      <label className="check">
        <input type="checkbox" checked={view.desc} onChange={(e) => go({ desc: e.target.checked })} /> Backwards
      </label>
      <div className="filters__save">
        {isNarrowed(view) && <Link href={home}>Show everything</Link>}
        {canEdit && saved && !sameCrmView(view, saved.config) && <ActionButton action={saveCrmView.bind(null, kind, saved.id, view)}>Save changes to “{saved.name}”</ActionButton>}
        {canEdit && (
          <details className="pop">
            <summary>Save as a view</summary>
            <div className="pop__body">
              <ActionForm action={saveCrmView.bind(null, kind, undefined, view)} className="fields">
                <label>
                  Name
                  <input name="name" required maxLength={80} autoComplete="off" placeholder="Mine to follow up" />
                </label>
                <p className="note">Everyone in the workspace can use it. “Me” in it means whoever is looking.</p>
                <button>Save</button>
              </ActionForm>
            </div>
          </details>
        )}
        {canEdit && saved?.canRemove && (
          <ActionButton action={removeCrmView.bind(null, kind, saved.id)} className="quiet" confirm={`Delete the view “${saved.name}”? What it shows stays.`}>
            Delete view
          </ActionButton>
        )}
      </div>
    </section>
  );
}

const WORDS: Record<CrmKind, [string, string]> = { contact: ["contact", "contacts"], company: ["company", "companies"] };

/** A list with a box in front of each contact or company, and what can be done to the ones chosen. */
export function CrmChooser({ kind, items, tags, people, canEdit, children }: { kind: CrmKind; items: string[]; tags: string[]; people: { id: string; name: string }[]; canEdit: boolean; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const [chosen, setChosen] = useState<string[]>([]);
  const [said, setSaid] = useState<{ text?: string | undefined; failed?: CrmSeveral["failed"] | undefined }>({});
  const [pending, start] = useTransition();
  const what = (n: number) => `${n} ${WORDS[kind][n === 1 ? 0 : 1]}`;
  const boxes = () => [...(list.current?.querySelectorAll<HTMLInputElement>("input[name=item]") ?? [])];
  const count = () => setChosen(boxes().flatMap((b) => (b.checked ? [b.value] : [])));
  // The list changes while some are chosen.
  useEffect(count, [items.join()]);
  const run = (change: CrmChange, done: string) =>
    start(async () => {
      try {
        const { error, result } = await changeSeveral(kind, chosen, change);
        setSaid(result ? { text: result.done ? `${done} ${what(result.done)}.` : undefined, failed: result.failed } : { text: error });
      } catch {
        setSaid({ text: "That didn't reach the server. Check your connection and try again." });
      }
    });
  const pick = (label: string, change: (v: string) => void, children: ReactNode) => (
    <select aria-label={label} value="" disabled={pending} onChange={(e) => change(e.target.value)}>
      <option value="" disabled>
        {label}…
      </option>
      {children}
    </select>
  );
  return (
    <div ref={list} onChange={(e) => (e.target as HTMLInputElement).name === "item" && count()}>
      <div className="several">
        <label className="several__all">
          <input
            type="checkbox"
            checked={chosen.length > 0 && chosen.length === items.length}
            ref={(el) => {
              if (el) el.indeterminate = chosen.length > 0 && chosen.length < items.length;
            }}
            onChange={(e) => {
              for (const b of boxes()) b.checked = e.target.checked;
              count();
            }}
          />
          <span aria-live="polite">{chosen.length ? `${chosen.length} chosen` : "Choose all"}</span>
        </label>
        {chosen.length > 0 && (
          <div className="several__acts" role="group" aria-label={`Do to the chosen ${WORDS[kind][1]}`}>
            {canEdit && (
              <>
                {pick("Stage", (v) => run({ stage: v }, "Moved"), CONTACT_STAGES.map((s) => <option key={s} value={s}>{CONTACT_STAGE_LABEL[s]}</option>))}
                {pick("Give to", (v) => run({ ownerId: v === "nobody" ? null : v }, "Changed"), <><option value="nobody">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</>)}
                <form
                  className="inline"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run({ addTag: String(new FormData(e.currentTarget).get("tag")) }, "Tagged");
                    e.currentTarget.reset();
                  }}
                >
                  <input name="tag" list="crm-tags-all" required maxLength={40} placeholder="Add a tag" aria-label="Add a tag" autoComplete="off" />
                  <datalist id="crm-tags-all">{tags.map((t) => <option key={t} value={t} />)}</datalist>
                  <button disabled={pending}>Add</button>
                </form>
                {tags.length > 0 && pick("Take off a tag", (v) => run({ takeTag: v }, "Changed"), tags.map((t) => <option key={t}>{t}</option>))}
                <label className="inline">
                  Follow up on
                  <input type="date" disabled={pending} onChange={(e) => e.target.value.length === 10 && e.target.value > "2000" && run({ followUpOn: e.target.value }, "Set a follow-up for")} />
                </label>
              </>
            )}
            {kind === "contact" && (
              <>
                {(["csv", "vcf"] as const).map((format) => (
                  <a key={format} href={`/api/contacts/export?${new URLSearchParams([["format", format], ...chosen.map((id) => ["id", id])])}`} download>
                    {format === "csv" ? "CSV" : "vCard"}
                  </a>
                ))}
                {canEdit && chosen.length === 2 && (
                  <button type="button" className="quiet" onClick={() => router.push(`/contacts/merge?keep=${chosen[0]}&other=${chosen[1]}`)}>
                    Merge…
                  </button>
                )}
              </>
            )}
            {canEdit && (
              <button type="button" className="quiet danger" disabled={pending} onClick={() => window.confirm(`Delete ${what(chosen.length)}, with the discussion about them? This can't be undone.`) && run({ remove: true }, "Deleted")}>
                Delete
              </button>
            )}
          </div>
        )}
      </div>
      <p className="note" role="status" hidden={!said.text}>
        {said.text}
      </p>
      {!!said.failed?.length && (
        <div className="form-error" role="alert">
          <p>{what(said.failed.length)} couldn&apos;t be changed:</p>
          <ul>
            {said.failed.map((f) => (
              <li key={f.id}>
                {f.name}: {f.error}
              </li>
            ))}
          </ul>
        </div>
      )}
      {children}
    </div>
  );
}
