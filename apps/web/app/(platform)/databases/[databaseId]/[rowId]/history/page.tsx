import type { Metadata } from "next";
import Link from "@/components/link";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { first, type Search } from "@/lib/view";
import { History, type Point } from "../../../../notes/[noteId]/history/history";
import { restorePage } from "../../../actions";

type Props = { params: Promise<{ databaseId: string; rowId: string }>; searchParams: Promise<Search> };

export const metadata: Metadata = { title: "Earlier versions" };

export default async function PageHistory({ params, searchParams }: Props) {
  const session = await requireSession();
  const { databaseId, rowId } = await params;
  const [{ title }, now, versions, tz] = await Promise.all([orNotFound(team().databases.row(session, databaseId, rowId)), orNotFound(team().pages.text(session, rowId)), team().pages.versions(session, rowId), timeZone()]);
  const member = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const points: Point[] = versions.map((v) => ({ id: v.id, when: fullDate(v.savedAt, tz), who: v.savedByName })).reverse();
  if (now) points.push({ id: null, when: fullDate(now.updatedAt, tz), who: auth().listWorkspaceMembers(session.workspaceId).find((m) => m.user.id === now.updatedBy)?.user.name ?? "Former member" });
  return (
    <div className="page">
      <p className="crumb">
        <Link href={`/databases/${databaseId}/${rowId}`} data-hotkey="u">
          Back to the row
        </Link>
      </p>
      <h1>{title}</h1>
      {!now || versions.length === 0 ? (
        <div className="empty">
          <p>No earlier versions yet. They&apos;re kept every ten minutes or so while the page is being changed.</p>
        </div>
      ) : (
        <History url={`/api/rows/${rowId}/versions`} points={points} now={now.text} start={first((await searchParams).at)} restore={member ? restorePage.bind(null, databaseId, rowId) : undefined} />
      )}
    </div>
  );
}
