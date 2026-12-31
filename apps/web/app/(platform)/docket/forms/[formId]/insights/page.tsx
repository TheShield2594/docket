import type { Metadata } from "next";
import Link from "next/link";
import { orNotFound, requireSession } from "@/lib/guard";
import { formsService, stats } from "@/lib/platform";
import "./insights.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Insights" };

type Props = { params: Promise<{ formId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const real = (v: string | string[] | undefined) => (typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v) ? v : undefined);
const share = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");
const took = (s: number) => (s < 90 ? `${s} seconds` : `${Math.round(s / 60)} minutes`);

/** A row of a table that is also a bar chart: the number, and a bar as long as its share. */
function Row({ name, note, n, of }: { name: string; note?: string; n: number; of: number }) {
  return (
    <tr>
      <th scope="row">
        {name}
        {note && <span className="note"> {note}</span>}
      </th>
      <td className="in-n">{n}</td>
      <td className="in-n">{share(n, of)}</td>
      <td className="in-bar" aria-hidden="true">
        <span style={{ width: `${of ? Math.min(100, (n / of) * 100) : 0}%` }} />
      </td>
    </tr>
  );
}

/** How far people get with a form, and where they stop. */
export default async function InsightsPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { formId } = await params;
  const query = await searchParams;
  const form = await orNotFound(formsService().get(session, formId));
  const [from, to] = [real(query.from), real(query.to)];
  const asked = Number(query.version);
  const version = Number.isInteger(asked) && asked >= 1 && asked <= (form.publishedVersion ?? 0) ? asked : undefined;
  const d = await orNotFound(stats().insights(session, formId, { version, from, to }));
  const left = d.leaves.reduce((n, l) => n + l.count, 0);

  return (
    <div className="wide">
      <p className="note">
        <Link href="/docket">Forms</Link> / <Link href={`/docket/forms/${formId}`}>{form.draft.title}</Link> /
      </p>
      <h1>Insights</h1>
      <form method="get" className="in-filter" aria-label="Choose what to count">
        <label>
          Version
          <select name="version" defaultValue={version ?? ""}>
            <option value="">All</option>
            {d.versions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          From
          <input type="date" name="from" defaultValue={from} />
        </label>
        <label>
          To
          <input type="date" name="to" defaultValue={to} />
        </label>
        <button type="submit">Show</button>
        {(version || from || to) && <Link href={`/docket/forms/${formId}/insights`}>Show everything</Link>}
      </form>

      {d.views + d.starts + d.submits === 0 ? (
        <p className="panel">Nothing counted {version || from || to ? "for this choice" : "yet"}.</p>
      ) : (
        <>
          <section aria-labelledby="far-h">
            <h2 id="far-h">How far people get</h2>
            <table className="in-table">
              <thead>
                <tr>
                  <th scope="col">Step</th>
                  <th scope="col" className="in-n">
                    People
                  </th>
                  <th scope="col" className="in-n">
                    Of those who opened it
                  </th>
                  <th aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                <Row name="Opened the form" n={d.views} of={d.views} />
                <Row name="Answered something" n={d.starts} of={d.views} />
                {d.pages.length > 1 && d.pages.map((p) => <Row key={p.id} name={`Reached “${p.title}”`} n={p.count} of={d.views} />)}
                <Row name="Sent it" n={d.submits} of={d.views} />
              </tbody>
            </table>
            {d.seconds !== null && <p>From the first answer to sending it takes {took(d.seconds)} on average.</p>}
          </section>

          <section aria-labelledby="stop-h">
            <h2 id="stop-h">Where people stop</h2>
            {left === 0 ? (
              <p>Nobody has left part way through.</p>
            ) : (
              <table className="in-table">
                <caption className="note">The last question they touched before they left without sending or saving</caption>
                <thead>
                  <tr>
                    <th scope="col">Question</th>
                    <th scope="col" className="in-n">
                      People
                    </th>
                    <th scope="col" className="in-n">
                      Of those who left
                    </th>
                    <th aria-hidden="true" />
                  </tr>
                </thead>
                <tbody>
                  {d.leaves.map((l) => (
                    <Row key={l.id} name={l.label} {...(d.pages.length > 1 ? { note: `on “${l.page}”` } : {})} n={l.count} of={left} />
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
      <p className="note">
        These are only counts, by day in UTC. No answers, addresses or cookies are kept, and browsers that ask not to be tracked aren&apos;t counted, so there can be more responses than this
        shows. {form.draft.settings.analytics.enabled ? "Counting can be turned off in the form's settings." : "Counting is turned off in the draft."}
      </p>
    </div>
  );
}
