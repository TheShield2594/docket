import { evaluateForm } from "@platform/docket/engine";
import { preparePublished } from "@platform/docket/server";
import type { ResponseData } from "@platform/docket/schema";
import { changedAnswers, todayIn } from "@platform/docket/ui/renderer";
import type { Metadata } from "next";
import Link from "next/link";
import { orNotFound, requireSession } from "@/lib/guard";
import { inbox } from "@/lib/platform";
import { hourClock } from "@/lib/time";
import { dateTime } from "../../labels";
import "../../inbox.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "What changed" };

type Props = { params: Promise<{ responseId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The answers now beside an earlier revision's, showing only what differs. */
export default async function RevisionsPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { responseId: id } = await params;
  const { from } = await searchParams;
  const d = await orNotFound(inbox().get(session, id));
  const earlier = await inbox().revisions(session, id);
  const r = d.response;
  const tz = d.form.definition.settings.timezone;
  const clock = await hourClock();
  const back = `/docket/responses/${id}`;
  // The one before unless they chose another.
  const old = earlier.find((e) => String(e.revision) === from) ?? earlier[0];

  const prepared = preparePublished(d.form.id, r.formVersion, d.form.definition);
  const read = (data: ResponseData) => evaluateForm(prepared, data, { today: todayIn(tz, r.submittedAt!), redacted: r.redactedFields });
  const changes = old ? changedAnswers(prepared, read(old.data), read(r.data)) : [];
  // An earlier one was in place from the edit before it until its own.
  const since = (revision: number) => earlier.find((e) => e.revision === revision - 1)?.editedAt ?? r.submittedAt!;

  return (
    <div className="rd">
      <p className="note">
        <Link href="/docket/responses">Responses</Link> / <Link href={back}>{d.reference}</Link> /
      </p>
      <h1>What changed</h1>
      {!old ? (
        <p>The respondent hasn&apos;t changed their answers.</p>
      ) : (
        <>
          <form method="get" className="inline">
            <label htmlFor="from">Compare revision {r.revision}, the answers now, with</label>
            <select id="from" name="from" defaultValue={String(old.revision)}>
              {earlier.map((e) => (
                <option key={e.revision} value={e.revision}>
                  Revision {e.revision}, {dateTime(since(e.revision), tz, clock)}
                </option>
              ))}
            </select>
            <button type="submit">Compare</button>
          </form>
          {changes.length ? (
            <div className="rd-compare">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Question</th>
                    <th scope="col">Revision {old.revision}</th>
                    <th scope="col">Now</th>
                  </tr>
                </thead>
                <tbody>
                  {changes.map((c, i) => (
                    <tr key={i}>
                      <th scope="row">{c.label}</th>
                      <td>{c.before}</td>
                      <td>{c.after}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>Nothing differs between them.</p>
          )}
          <p className="note">Files the respondent took out are deleted, though their names stay here.</p>
        </>
      )}
    </div>
  );
}
