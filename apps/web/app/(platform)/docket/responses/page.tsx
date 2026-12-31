import type { Metadata } from "next";
import Link from "next/link";
import { Flash } from "@/app/(platform)/flash";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, formsService, inbox } from "@/lib/platform";
import { defaultDir, INBOX_SORTS, type InboxSort } from "@platform/docket/server";
import { waiting } from "@/lib/triage";
import { humanise, shortDate } from "./labels";
import "./inbox.css";
import { TriageTable } from "./triage";

export const metadata: Metadata = { title: "Responses" };
export const dynamic = "force-dynamic";

type Search = Record<string, string | undefined>;

export default async function InboxPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await requireSession();
  const params = await searchParams;
  const { notice, error } = params;
  const formId = params.form || undefined;
  const group = params.group || "open";
  const assignee = params.assignee || undefined;
  const q = params.q?.trim() || undefined;
  const late = params.late === "1";
  const sort: InboxSort = INBOX_SORTS.find((x) => x === params.sort) ?? "submitted";
  const dir = params.dir === "asc" || params.dir === "desc" ? params.dir : defaultDir(sort);
  const pageNo = Number(params.page) || 1;

  const [result, forms] = await Promise.all([orNotFound(inbox().list(session, { formId, group, assignee, q, late, sort, dir, page: pageNo })), orNotFound(formsService().list(session))]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const published = forms.filter((f) => f.publishedVersion);
  const formTitle = formId ? forms.find((f) => f.id === formId)?.title : undefined;

  const href = (change: Search) => {
    const next = new URLSearchParams();
    const merged: Search = { form: formId, group, assignee, q, late: late ? "1" : undefined, sort: sort === "submitted" ? undefined : sort, dir: dir === defaultDir(sort) ? undefined : dir, ...change };
    for (const [k, v] of Object.entries(merged)) if (v && !(k === "group" && v === "open") && !(k === "page" && v === "1")) next.set(k, v);
    const s = next.toString();
    return s ? `/docket/responses?${s}` : "/docket/responses";
  };

  const which = group === "open" ? "open" : group === "all" ? "" : group === "decided" || group === "closed" ? group : `“${humanise(group)}”`;
  const nothing = q
    ? "Nothing matches that search here."
    : late
      ? "Nothing here is over its target."
      : `No ${which ? `${which} ` : ""}responses${assignee === "me" ? " assigned to you" : assignee === "none" ? " without someone assigned" : assignee ? " assigned to them" : ""}.`;

  const tabs = [
    { id: "open", label: "Open" },
    ...result.stages.map((s) => ({ id: s, label: humanise(s) })),
    { id: "decided", label: "Decided" },
    { id: "closed", label: "Closed" },
    { id: "all", label: "All" },
  ];
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const canExport = canEdit;
  const exportHref = (format: "csv" | "json") => {
    const p = new URLSearchParams({ format, group });
    if (assignee) p.set("assignee", assignee);
    if (q) p.set("q", q);
    if (late) p.set("late", "1");
    return `/api/docket/forms/${formId}/responses?${p}`;
  };
  const newest = sort === "submitted" && dir === "desc";
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const filtered = Boolean(assignee || q || late);
  const clear = { assignee: undefined, q: undefined, late: undefined, page: undefined };
  /** Each column's button: the other way if it's the one in use, or else its usual way. */
  const sortHref = Object.fromEntries(
    INBOX_SORTS.map((x) => {
      const way = x !== sort ? defaultDir(x) : dir === "asc" ? "desc" : "asc";
      return [x, href({ sort: x === "submitted" ? undefined : x, dir: way === defaultDir(x) ? undefined : way, page: undefined })];
    }),
  ) as Record<InboxSort, string>;
  const open = (result.counts.open ?? 0) > 0 && group !== "open";

  return (
    <div className="ib">
      <header className="ib-band">
        <div className="ib-band__title">
          <h1>{formTitle ?? "Responses"}</h1>
          <p className="note">{formTitle ? "Responses to this form" : "From every form in this workspace"}</p>
        </div>
        <nav aria-label="Response groups" className="ib-groups">
          <ul>
            {tabs.map((t) => (
              <li key={t.id}>
                <Link href={href({ group: t.id, page: undefined })} aria-current={group === t.id ? "page" : undefined} className="ib-group">
                  <span className="ib-group__n">{result.counts[t.id] ?? 0}</span>
                  <span className="ib-group__label">{t.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <Flash notice={notice} error={error} />
      {result.overLimit > 0 && (
        <p className="flash flash--limit" role="status">
          {result.overLimit === 1 ? "1 response" : `${result.overLimit} responses`} arrived after your plan&apos;s limit was reached. Every one was saved and is
          shown here as normal; nothing is held back.
        </p>
      )}

      <form className="ib-filters" method="get" action="/docket/responses" role="search" aria-label="Filter responses">
        {group !== "open" && <input type="hidden" name="group" value={group} />}
        {sort !== "submitted" && <input type="hidden" name="sort" value={sort} />}
        {dir !== defaultDir(sort) && <input type="hidden" name="dir" value={dir} />}
        <div className="ib-field">
          <label htmlFor="f-form">Form</label>
          <select id="f-form" name="form" defaultValue={formId ?? ""}>
            <option value="">All forms</option>
            {published.map((f) => (
              <option key={f.id} value={f.id}>
                {f.title}
              </option>
            ))}
          </select>
        </div>
        <div className="ib-field">
          <label htmlFor="f-assignee">Assigned to</label>
          <select id="f-assignee" name="assignee" defaultValue={assignee ?? ""}>
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="none">Nobody</option>
            {members
              .filter((m) => m.user.id !== session.user.id)
              .map((m) => (
                <option key={m.user.id} value={m.user.id}>
                  {m.user.name}
                </option>
              ))}
          </select>
        </div>
        <div className="ib-field ib-field--grow">
          <label htmlFor="f-q">Search</label>
          <input id="f-q" name="q" type="search" defaultValue={q ?? ""} placeholder="Reference, name or any answer" maxLength={200} />
        </div>
        {(result.hasTargets || late) && (
          <label className="ib-late">
            <input type="checkbox" name="late" value="1" defaultChecked={late} /> Over target ({result.late})
          </label>
        )}
        <button type="submit">Show</button>
        {filtered && (
          <Link className="ib-clear" href={href(clear)}>
            Clear filters
          </Link>
        )}
      </form>

      {result.rows.length === 0 ? (
        <div className="empty">
          {result.counts.all === 0 && !filtered ? (
            <>
              <p>No responses yet. They appear here as soon as someone submits a published form.</p>
              <p className="ib-empty-keys">
                Press <kbd>?</kbd> for all shortcuts. With responses here: <kbd>j</kbd>/<kbd>k</kbd> move, <kbd>o</kbd> open, <kbd>x</kbd> select{canEdit ? <>, <kbd>e</kbd> close</> : null}.
              </p>
            </>
          ) : (
            <>
              <p>{nothing}</p>
              <p className="ib-empty-links">
                {assignee === "me" && (result.unassigned ?? 0) > 0 && <Link href={href({ ...clear, group: undefined, assignee: "none" })}>{result.unassigned} open with nobody assigned</Link>}
                {open && <Link href={href({ group: undefined, page: undefined })}>All {result.counts.open} open</Link>}
                {filtered && <Link href={href(clear)}>Clear the filters</Link>}
                {group !== "all" && (result.counts.all ?? 0) > 0 && <Link href={href({ group: "all", page: undefined })}>Look in all {result.counts.all}</Link>}
              </p>
              <p className="ib-empty-keys">
                Press <kbd>?</kbd> for all shortcuts. With responses here: <kbd>j</kbd>/<kbd>k</kbd> move, <kbd>o</kbd> open, <kbd>x</kbd> select{canEdit ? <>, <kbd>e</kbd> close</> : null}.
              </p>
            </>
          )}
        </div>
      ) : (
        <>
          <TriageTable
            canEdit={canEdit}
            currentUserId={session.user.id}
            showForm={!formId}
            members={members.map((m) => ({ id: m.user.id, name: m.user.name }))}
            stages={result.stages.map((id) => ({ id, label: humanise(id) }))}
            sort={{ by: sort, dir, href: sortHref }}
            rows={result.rows.map((r) => ({
              id: r.id,
              reference: r.reference,
              formTitle: r.formTitle,
              status: r.status,
              firstStage: r.firstStage,
              outcome: r.outcome,
              closed: r.closed,
              assigneeId: r.assigneeId,
              assigneeName: r.assigneeName,
              summary: r.summary,
              overLimit: r.overLimit,
              submittedAt: r.submittedAt.toISOString(),
              submittedLabel: shortDate(r.submittedAt),
              waiting: waiting(r.waitingSince, r.targetDays),
            }))}
          />
          {formId && canExport && (
            <p className="ib-export note">
              Download these {result.total}: <a href={exportHref("csv")}>CSV</a> · <a href={exportHref("json")}>JSON</a>. Columns are named by question ID. Each
              download is noted in the responses&apos; activity.
            </p>
          )}
          {!formId && canExport && <p className="ib-export note">To download responses, choose a form above.</p>}
          {pages > 1 && (
            <nav className="ib-pages" aria-label="Pages">
              {result.page > 1 ? <Link href={href({ page: String(result.page - 1) })}>{newest ? "Newer" : "Previous"}</Link> : <span />}
              <span className="note">
                Page {result.page} of {pages}
              </span>
              {result.page < pages ? <Link href={href({ page: String(result.page + 1) })}>{newest ? "Older" : "Next"}</Link> : <span />}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
