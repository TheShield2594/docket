import { isImage, isPreviewable, TRASH_DAYS } from "@platform/team/model";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import { Favourite } from "@/components/favourite";
import Link from "@/components/link";
import { Mute } from "@/components/mute";
import { Linked } from "@/components/record";
import { Seen } from "@/components/shell";
import { NewVersion } from "@/components/upload";
import { bytes } from "@/lib/bytes";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { deleteFile, openedFile, moveFile, renameFile, restoreFile } from "../actions";
import { PlaceOptions } from "../places";
import { Shown } from "./shown";

type Props = { params: Promise<{ fileId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().files.get(await requireSession(), (await params).fileId))).file.name };
}

export default async function FilePage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { fileId: id } = await params;
  const [{ file, versions, channel, linked }, places, tz] = await Promise.all([orNotFound(team().files.get(session, id)), team().files.places(session), timeZone()]);
  const clock = await hourClock();
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const wanted = Number((await searchParams).version);
  const shown = versions.find((v) => v.number === wanted) ?? versions[0]!;
  // Read here and shown as words, so nothing in the file can run.
  const words = isPreviewable(shown.mimeType) ? null : await team().files.shown(session, id, shown.number);
  const src = `/api/files/${id}?version=${shown.number}`;
  const back = file.folderId ? `/files?folder=${file.folderId}` : file.ownerId ? "/files?space=private" : file.channelId ? "/files?space=chats" : "/files";
  return (
    <div className="page">
      <Seen action={openedFile.bind(null, id)} on={id} />
      <p className="crumb">
        <Link href={back} data-hotkey="u">
          Files
        </Link>
        {places.find((p) => p.id === file.folderId) && ` / ${places.find((p) => p.id === file.folderId)!.label}`}
        {!file.folderId && file.ownerId && " / Only me"}
      </p>
      <header className="bar">
        <h1>{file.name}</h1>
        <span className="push">
          <Favourite session={session} about={{ kind: "file", id }} />
        </span>
        <a href={src} download className="button button--primary">
          Download
        </a>
      </header>
      <div className="record">
        <div className="record__main">
          {shown.number !== file.version && (
            <p className="flash" role="status">
              This is version {shown.number}, from {fullDate(shown.createdAt, tz, clock)}.{" "}
              {canEdit && <ActionButton action={restoreFile.bind(null, id, shown.number)}>Make this the newest again</ActionButton>} <Link href={`/files/${id}`}>See the newest</Link>
            </p>
          )}
          {isImage(shown.mimeType) ? (
            // The browser shows the file itself: nothing is resized or cached on the way.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`${src}&view`} alt={`Preview of ${file.name}`} className="preview" />
          ) : isPreviewable(shown.mimeType) ? (
            <iframe src={`${src}&view`} title={`Preview of ${file.name}`} className="preview preview--page" />
          ) : words ? (
            <Shown it={words} />
          ) : (
            <div className="empty">
              <p>There&apos;s no preview for this kind of file. Download it to open it.</p>
            </div>
          )}
        </div>
        <aside className="record__side" aria-label="Details">
          <p className="note">
            {bytes(shown.size)}. {file.ownerId ? "Only you can see this file." : channel ? <>Only people in <Link href={channel.href}>{channel.title}</Link> can see this file.</> : "Everyone in the workspace can see this file."}
          </p>
          <section className="block" aria-labelledby="versions-h">
            <h2 id="versions-h">Versions</h2>
            <ul className="linked">
              {versions.map((v) => (
                <li key={v.number}>
                  <Link href={v.number === file.version ? `/files/${id}` : `/files/${id}?version=${v.number}`} aria-current={v.number === shown.number ? "page" : undefined}>
                    <span>{fullDate(v.createdAt, tz, clock)}</span>
                    <span className="linked__detail">
                      {v.createdByName}, {bytes(v.size)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {canEdit && <NewVersion id={id} />}
          </section>
          <Linked items={linked} />
          <Mute session={session} about={{ kind: "file", id }} />
          {canEdit && (
            <details className="edit">
              <summary>Rename or move</summary>
              <div className="fields">
                <ActionForm action={renameFile.bind(null, id)} className="fields" key={file.name}>
                  <label>
                    Name
                    <input name="name" required maxLength={200} defaultValue={file.name} autoComplete="off" />
                  </label>
                  <button>Rename</button>
                </ActionForm>
                <ActionForm action={moveFile.bind(null, id)} className="fields" key={`${file.folderId}:${file.ownerId}`}>
                  <label>
                    Move to
                    <select name="to" defaultValue={file.folderId ?? (file.ownerId ? "private" : "shared")}>
                      <PlaceOptions places={places} />
                    </select>
                  </label>
                  <button>Move</button>
                </ActionForm>
              </div>
            </details>
          )}
          {canEdit && (role === "admin" || file.createdBy === session.user.id) && (
            <ActionButton action={deleteFile.bind(null, id)} className="quiet danger" confirm={`Delete this file and all its versions? You can put it back from the trash for ${TRASH_DAYS} days.`}>
              Delete file
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
