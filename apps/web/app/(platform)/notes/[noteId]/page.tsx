import type { Metadata } from "next";
import Link from "@/components/link";
import { Approved } from "@/components/approved";
import { ActionButton, ActionForm } from "@/components/forms";
import { Linked } from "@/components/record";
import { Rich } from "@/components/rich";
import { SeenByBadge, Sharing } from "@/components/seen-by";
import { Seen } from "@/components/shell";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { deleteNote, renameNote, restoreVersion, setPrivate } from "../actions";
import { NoteEditor } from "./editor";

type Props = { params: Promise<{ noteId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().notes.get(await requireSession(), (await params).noteId))).note.title };
}

export default async function NotePage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { noteId: id } = await params;
  const { version: versionId } = await searchParams;
  const [{ note, canChange, linked }, start, versions, seen, tz] = await Promise.all([orNotFound(team().notes.get(session, id)), orNotFound(team().notes.pull(session, id, 0)), team().notes.versions(session, id), orNotFound(team().shares.seenBy(session, { kind: "note", id })), timeZone()]);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer" && canChange;
  const own = note.createdBy === session.user.id;
  const approvals = await team().assistant.approvals(session, "note", [id]);
  const version = versions.find((v) => v.id === versionId);
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "note", id }])} on={id} />
      <p className="crumb">
        <Link href="/notes" data-hotkey="u">
          Notes
        </Link>{" "}
        <SeenByBadge seen={seen} />
      </p>
      {canEdit && !version ? (
        <ActionForm action={renameNote.bind(null, id)} auto className="retitle" key={note.title}>
          <h1 className="sr-only">{note.title}</h1>
          <input name="title" defaultValue={note.title} required maxLength={200} aria-label="Title" autoComplete="off" />
        </ActionForm>
      ) : (
        <h1>{note.title}</h1>
      )}
      <div className="record">
        <div className="record__main">
          <Approved list={approvals.get(id)} tz={tz} />
          {version ? (
            <>
              <p className="flash" role="status">
                This is how the note looked on {fullDate(version.savedAt, tz)}, after {version.savedByName}&apos;s edits.{" "}
                {canEdit && <ActionButton action={restoreVersion.bind(null, id, version.id)}>Put this version back</ActionButton>} <Link href={`/notes/${id}`}>Back to the note</Link>
              </p>
              <Rich text={version.text} base={1} />
            </>
          ) : (
            <NoteEditor key={id} id={id} start={{ seq: start.seq, update: start.update && Buffer.from(start.update).toString("base64") }} user={{ id: session.user.id, name: session.user.name }} canEdit={canEdit} isPrivate={note.isPrivate} />
          )}
        </div>
        <aside className="record__side" aria-label="Details">
          <Sharing session={session} about={{ kind: "note", id }} seen={seen} note="Files attached to it stay private." />
          <Linked items={linked} />
          {canChange && (
            <section className="block" aria-labelledby="versions-h">
              <h2 id="versions-h">Earlier versions</h2>
              {versions.length === 0 ? (
                <p className="note">Kept every ten minutes or so while the note is being changed.</p>
              ) : (
                <ul className="linked">
                  {versions.slice(0, 20).map((v) => (
                    <li key={v.id}>
                      <Link href={`/notes/${id}?version=${v.id}`} aria-current={v.id === versionId ? "page" : undefined}>
                        <span>{fullDate(v.savedAt, tz)}</span>
                        <span className="linked__detail">{v.savedByName}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {own && canEdit && <ActionButton action={setPrivate.bind(null, id, !note.isPrivate)}>{note.isPrivate ? "Open to the whole workspace" : "Make private"}</ActionButton>}
          {canEdit && (own || role === "admin") && (
            <ActionButton action={deleteNote.bind(null, id)} className="quiet danger" confirm="Delete this note and its earlier versions? This can't be undone.">
              Delete note
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
