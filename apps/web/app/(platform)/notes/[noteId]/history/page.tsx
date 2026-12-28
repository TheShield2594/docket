import type { Metadata } from "next";
import Link from "@/components/link";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { first, type Search } from "@/lib/view";
import { duplicateNote, restoreVersion } from "../../actions";
import { History, type Point } from "./history";

type Props = { params: Promise<{ noteId: string }>; searchParams: Promise<Search> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `Versions of ${(await orNotFound(team().notes.get(await requireSession(), (await params).noteId))).note.title}` };
}

export default async function HistoryPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { noteId: id } = await params;
  const [{ note, canChange }, versions, tz] = await Promise.all([orNotFound(team().notes.get(session, id)), team().notes.versions(session, id), timeZone()]);
  const member = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const points: Point[] = [
    ...versions.map((v) => ({ id: v.id, when: fullDate(v.savedAt, tz), who: v.savedByName })).reverse(),
    { id: null, when: fullDate(note.updatedAt, tz), who: auth().listWorkspaceMembers(session.workspaceId).find((m) => m.user.id === note.updatedBy)?.user.name ?? "Former member" },
  ];
  return (
    <div className="page">
      <p className="crumb">
        <Link href={`/notes/${id}`} data-hotkey="u">
          Back to the note
        </Link>
      </p>
      <h1>{note.title}</h1>
      {versions.length === 0 ? (
        <div className="empty">
          <p>No earlier versions yet. They&apos;re kept every ten minutes or so while the note is being changed.</p>
        </div>
      ) : (
        <History url={`/api/notes/${id}/versions`} points={points} now={note.text} start={first((await searchParams).at)} restore={member && canChange ? restoreVersion.bind(null, id) : undefined} copy={member ? duplicateNote.bind(null, id) : undefined} />
      )}
    </div>
  );
}
