import { kindLabel, TRASH_DAYS } from "@platform/team/model";
import { readCover } from "@platform/team/note-look";
import type { Metadata } from "next";
import Link from "@/components/link";
import { Approved } from "@/components/approved";
import { Assist } from "@/components/assist";
import { Favourite } from "@/components/favourite";
import { ActionButton, ActionForm } from "@/components/forms";
import { Mute } from "@/components/mute";
import { Discussion, Linked } from "@/components/record";
import { SeenByBadge, Sharing } from "@/components/seen-by";
import { Seen } from "@/components/shell";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { commentOnNote, createNote, deleteNote, duplicateNote, renameNote, setPrivate, setTemplate } from "../actions";
import { NoteEditor } from "./editor";
import { Look } from "./look";
import { MoveNote } from "./move";

type Props = { params: Promise<{ noteId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().notes.get(await requireSession(), (await params).noteId))).note.title };
}

export default async function NotePage({ params }: Props) {
  const session = await requireSession();
  const { noteId: id } = await params;
  const [{ note, canChange, canRemove, linked, history, backlinks, path, children, along }, start, versions, seen, tz, gone] = await Promise.all([orNotFound(team().notes.get(session, id)), orNotFound(team().notes.pull(session, id, 0)), team().notes.versions(session, id, 5), orNotFound(team().shares.seenBy(session, { kind: "note", id })), timeZone(), orNotFound(team().notes.detached(session, id))]);
  const clock = await hourClock();
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer" && canChange;
  const own = note.createdBy === session.user.id;
  const cover = readCover(note.cover);
  // Whoever can't see the picture sees the note without one.
  const picture = cover?.type === "file" && (await team().resolve(session, [{ kind: "file", id: cover.id }])).size > 0;
  const anchors = history.flatMap((h) => (h.type === "comment" && h.row.anchor ? [{ id: h.row.id, anchor: h.row.anchor, open: !h.row.resolvedAt }] : []));
  const approvals = await team().assistant.approvals(session, "note", [id]);
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "note", id }])} on={String(history.length)} />
      <p className="crumb">
        <Link href="/notes" data-hotkey={path.length ? undefined : "u"}>
          Notes
        </Link>{" "}
        {path.map((p, i) => (
          <span key={p.id}>
            /{" "}
            <Link href={`/notes/${p.id}`} data-hotkey={i === path.length - 1 ? "u" : undefined}>
              {p.icon && `${p.icon} `}
              {p.title}
            </Link>{" "}
          </span>
        ))}
        {note.isTemplate && <span className="kind">template</span>} <SeenByBadge seen={seen} />
      </p>
      {cover?.type === "tone" && <div className={`cover cover--${cover.tone}`} />}
      {cover?.type === "file" && picture && <img src={`/api/files/${cover.id}?view`} alt="" className="cover" />}
      {canEdit && <Look id={id} icon={note.icon} cover={note.cover} />}
      <div className="note-title">
        {note.icon && <span className="note-title__icon">{note.icon}</span>}
      {canEdit ? (
        <ActionForm action={renameNote.bind(null, id)} auto className="retitle" key={note.title}>
          <h1 className="sr-only">{note.title}</h1>
          <input name="title" defaultValue={note.title} required maxLength={200} aria-label="Title" autoComplete="off" />
        </ActionForm>
      ) : (
        <h1>{note.title}</h1>
      )}
        <Assist session={session} about={{ kind: "note", id }} />
      </div>
      <div className="record">
        <div className="record__main">
          <Approved list={approvals.get(id)} tz={tz} />
          <NoteEditor key={id} id={id} start={{ seq: start.seq, update: start.update && Buffer.from(start.update).toString("base64") }} user={{ id: session.user.id, name: session.user.name }} canEdit={canEdit} initialText={note.text} anchors={anchors} />
          <Discussion items={history} tz={tz} me={session.user.id} canEdit={canEdit} members={auth().listWorkspaceMembers(session.workspaceId)} comment={commentOnNote.bind(null, id)} attach={canEdit ? { note: id } : undefined} about={{ gone }} />
        </div>
        <aside className="record__side" aria-label="Details">
          <Favourite session={session} about={{ kind: "note", id }} />
          {(children.length > 0 || (canEdit && !note.isTemplate)) && (
            <section className="block" aria-labelledby="inside-h">
              <h2 id="inside-h">Inside this note</h2>
              {children.length > 0 && (
                <ul className="linked">
                  {children.map((c) => (
                    <li key={c.id}>
                      <Link href={`/notes/${c.id}`}>
                        <span>
                          {c.icon && `${c.icon} `}
                          {c.title}
                        </span>
                        {c.isPrivate && <span className="linked__detail">private</span>}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              {canEdit && !note.isTemplate && (
                <ActionForm action={createNote} className="quick" aria-label="Start a note inside this one">
                  <input name="title" required maxLength={200} placeholder="Start a note inside…" aria-label="Title" autoComplete="off" />
                  <input type="hidden" name="parent" value={id} />
                  <button>Start</button>
                </ActionForm>
              )}
            </section>
          )}
          <Sharing session={session} about={{ kind: "note", id }} seen={seen} note="Files attached to it stay private." />
          {backlinks.length > 0 && (
            <section className="block" aria-labelledby="backlinks-h">
              <h2 id="backlinks-h">Linked from</h2>
              <ul className="linked">
                {backlinks.map((b) => (
                  <li key={b.href}>
                    <Link href={b.href}>
                      <span className="kind">{kindLabel(b.kind)}</span>
                      <span>
                        {b.icon && `${b.icon} `}
                        {b.title}
                      </span>
                    </Link>
                    {b.excerpt && <p className="linked__excerpt">{b.excerpt}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Linked items={linked} />
          <Mute session={session} about={{ kind: "note", id }} />
          {canChange && (
            <section className="block" aria-labelledby="versions-h">
              <h2 id="versions-h">Earlier versions</h2>
              {versions.length === 0 ? (
                <p className="note">Kept every ten minutes or so while the note is being changed.</p>
              ) : (
                <>
                  <ul className="linked">
                    {versions.map((v) => (
                      <li key={v.id}>
                        <Link href={`/notes/${id}/history?at=${v.id}`}>
                          <span>{fullDate(v.savedAt, tz, clock)}</span>
                          <span className="linked__detail">{v.savedByName}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <Link href={`/notes/${id}/history`}>Go through all versions</Link>
                </>
              )}
            </section>
          )}
          {canEdit && !note.isTemplate && <MoveNote id={id} parentId={note.parentId} />}
          {canEdit && (
            <ActionButton action={setTemplate.bind(null, id, !note.isTemplate)} title={note.isTemplate ? undefined : "New notes can start with what this one says"}>
              {note.isTemplate ? "Stop using as a template" : "Use as a template"}
            </ActionButton>
          )}
          {role !== "viewer" && <ActionButton action={duplicateNote.bind(null, id, undefined)}>Duplicate</ActionButton>}
          {own && canEdit && <ActionButton action={setPrivate.bind(null, id, !note.isPrivate)} confirm={!note.isPrivate && along.hidden ? `Make this private, with ${along.hidden === 1 ? "the note" : `the ${along.hidden} notes`} inside it that you started? Other people's stay as they are.` : undefined}>{note.isPrivate ? "Open to the whole workspace" : "Make private"}</ActionButton>}
          {canEdit && canRemove && (
            <ActionButton action={deleteNote.bind(null, id)} className="quiet danger" confirm={`Delete this note${along.removed ? ` and ${along.removed === 1 ? "the note" : `${along.removed} notes`} inside it` : ""}? You can put this back from the trash for ${TRASH_DAYS} days.`}>
              Delete note
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
