import type { Metadata } from "next";
import Link from "next/link";
import { Flash } from "@/app/(platform)/flash";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, formsService, inbox } from "@/lib/platform";
import { humanise, shortDate, standing } from "./labels";
import "./inbox.css";

export const metadata: Metadata = { title: "Docket" };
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
  const pageNo = Number(params.page) || 1;

  const [result, forms] = await Promise.all([orNotFound(inbox().list(session, { formId, group, assignee, q, page: pageNo })), orNotFound(formsService().list(session))]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const published = forms.filter((f) => f.publishedVersion);
  const formTitle = formId ? forms.find((f) => f.id === formId)?.title : undefined;

  const href = (change: Search) => {
    const next = new URLSearchParams();
    const merged: Search = { form: formId, group, assignee, q, ...change };
    for (const [k, v] of Object.entries(merged)) if (v && !(k === "group" && v === "open") && !(k === "page" && v === "1")) next.set(k, v);
    const s = next.toString();
    return s ? `/docket/responses?${s}` : "/docket/responses";
  };

  const tabs = [
    { id: "open", label: "Open" },
    ...result.stages.map((s) => ({ id: s, label: humanise(s) })),
    { id: "decided", label: "Decided" },
    { id: "closed", label: "Closed" },
    { id: "all", label: "All" },
  ];
  const canExport = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const exportHref = (format: "csv" | "json") => {
    const p = new URLSearchParams({ format, group });
    if (assignee) p.set("assignee", assignee);
    if (q) p.set("q", q);
    return `/api/docket/forms/${formId}/responses?${p}`;
  };
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
  const filtered = Boolean(assignee || q);

  return (
    <div className="ib">
      <header className="ib-band">
        <div className="ib-band__title">
          <h1>{formTitle ?? "Docket"}</h1>
          <p className="note">{formTitle ? "Responses to this form" : "Responses to every form in this workspace"}</p>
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
        <button type="submit">Show</button>
        {filtered && (
          <Link className="ib-clear" href={href({ assignee: undefined, q: undefined, page: undefined })}>
            Clear filters
          </Link>
        )}
      </form>

      {result.rows.length === 0 ? (
        <div className="empty">
          {result.counts.all === 0 && !filtered ? (
            <p>No responses yet. They appear here as soon as someone submits a published form.</p>
          ) : (
            <>
              <p>Nothing matches here.</p>
              <p className="ib-empty-links">
                {filtered && <Link href={href({ assignee: undefined, q: undefined, page: undefined })}>Clear the filters</Link>}
                {group !== "all" && (result.counts.all ?? 0) > 0 && <Link href={href({ group: "all", page: undefined })}>Look in all {result.counts.all}</Link>}
              </p>
            </>
          )}
        </div>
      ) : (
        <>
          <table className="ib-table">
            <caption className="sr-only">
              {result.total} {result.total === 1 ? "response" : "responses"}, newest first
            </caption>
            <thead>
              <tr>
                <th scope="col">Where it stands</th>
                <th scope="col">Respondent</th>
                <th scope="col">Reference</th>
                {!formId && <th scope="col">Form</th>}
                <th scope="col">Assigned to</th>
                <th scope="col">Submitted</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r) => {
                const s = standing(r);
                return (
                  <tr key={r.id}>
                    <td className="ib-standing-cell">
                      <span className="ib-standing">
                        <span className={`ib-shape ib-shape--${s.shape}`} aria-hidden="true" />
                        {s.text}
                        {r.overLimit && <span className="ib-tag">over limit</span>}
                      </span>
                    </td>
                    <td className="ib-who">
                      <Link href={`/docket/responses/${r.id}`} className="ib-open">
                        {r.summary || "No name given"}
                      </Link>
                    </td>
                    <td className="tag">{r.reference}</td>
                    {!formId && <td className="ib-form">{r.formTitle}</td>}
                    <td className={r.assigneeName ? undefined : "ib-none"}>{r.assigneeName ?? "Nobody"}</td>
                    <td>
                      <time dateTime={r.submittedAt.toISOString()}>{shortDate(r.submittedAt)}</time>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {formId && canExport && (
            <p className="ib-export note">
              Download these {result.total}: <a href={exportHref("csv")}>CSV</a> · <a href={exportHref("json")}>JSON</a>. Columns are named by question ID. Each
              download is noted in the responses&apos; activity.
            </p>
          )}
          {!formId && canExport && <p className="ib-export note">To download responses, choose a form above.</p>}
          {pages > 1 && (
            <nav className="ib-pages" aria-label="Pages">
              {result.page > 1 ? <Link href={href({ page: String(result.page - 1) })}>Newer</Link> : <span />}
              <span className="note">
                Page {result.page} of {pages}
              </span>
              {result.page < pages ? <Link href={href({ page: String(result.page + 1) })}>Older</Link> : <span />}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
