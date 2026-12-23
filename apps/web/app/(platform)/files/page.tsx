import type { FileSpace } from "@platform/team/server";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { UploadArea } from "@/components/upload";
import { bytes } from "@/lib/bytes";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { createFolder, deleteFolder, moveFolder, renameFolder } from "./actions";
import { PlaceOptions } from "./places";

export const metadata: Metadata = { title: "Files" };
const SPACES: { id: FileSpace; label: string }[] = [
  { id: "shared", label: "Shared" },
  { id: "private", label: "Only me" },
  { id: "chats", label: "From private chats" },
];
const EMPTY: Record<FileSpace, string> = {
  shared: "No files here yet. Everyone in the workspace can see what's added here.",
  private: "Nothing here yet. Only you can see what's added here.",
  chats: "Files added in private channels and direct messages show here for the people in them.",
};

export default async function FilesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const wanted = SPACES.find((x) => x.id === p.space)?.id;
  const [list, places, used, tz] = await Promise.all([orNotFound(team().files.list(session, { folderId: p.folder, space: wanted, q: p.q })), team().files.places(session), team().files.used(session), timeZone()]);
  const { space, folder, path, folders, files } = list;
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const root = space === "shared" ? "/files" : `/files?space=${space}`;
  const up = path.length > 1 ? `/files?folder=${path.at(-2)!.id}` : root;

  const rows = (
    <>
      {folders.length + files.length === 0 ? (
        <div className="empty">
          <p>{p.q ? "No files match that." : folder ? "This folder is empty." : EMPTY[space]}</p>
        </div>
      ) : (
        <ul className="rows">
          {folders.map((f) => (
            <li key={f.id} data-row className="row">
              <span className="kind">folder</span>
              <Link href={`/files?folder=${f.id}`} className="row__main">
                <span className="row__line">
                  <strong>{f.name}</strong>
                </span>
              </Link>
            </li>
          ))}
          {files.map((f) => (
            <li key={f.id} data-row className="row">
              <span className="kind">file</span>
              <Link href={`/files/${f.id}`} className="row__main">
                <span className="row__line">{f.name}</span>
              </Link>
              {p.q && (f.ownerId || f.channelId) && <span className="kind">{f.ownerId ? "only you" : "private chat"}</span>}
              <span className="count">{bytes(f.size)}</span>
              <span className="row__who">{f.updatedByName}</span>
              <time dateTime={f.updatedAt.toISOString()} title={fullDate(f.updatedAt, tz)}>
                {brief(f.updatedAt, tz)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  return (
    <div className="page">
      {folder && (
        <nav className="crumb" aria-label="Folders">
          <Link href={root} data-hotkey={path.length === 1 ? "u" : undefined}>
            {space === "private" ? "Only me" : "Shared"}
          </Link>
          {path.slice(0, -1).map((f, i) => (
            <span key={f.id}>
              {" / "}
              <Link href={`/files?folder=${f.id}`} data-hotkey={i === path.length - 2 ? "u" : undefined}>
                {f.name}
              </Link>
            </span>
          ))}
        </nav>
      )}
      <header className="bar">
        <h1>{folder?.name ?? "Files"}</h1>
        {!folder && (
          <nav aria-label="Who can see them" className="tabs">
            {SPACES.map((x) => (
              <Link key={x.id} href={x.id === "shared" ? "/files" : `/files?space=${x.id}`} aria-current={!p.q && x.id === space ? "page" : undefined}>
                {x.label}
              </Link>
            ))}
          </nav>
        )}
        <form action="/files" role="search" className="push">
          <input type="search" name="q" defaultValue={p.q} placeholder="Search file names" aria-label="Search file names" />
        </form>
      </header>
      {canEdit && !p.q && space !== "chats" ? (
        <UploadArea where={folder ? { folder: folder.id } : { home: space }}>{rows}</UploadArea>
      ) : (
        rows
      )}
      {canEdit && !p.q && space !== "chats" && (
        <details className="edit">
          <summary>New folder</summary>
          <ActionForm action={createFolder.bind(null, folder?.id, space === "private")} reset className="quick">
            <input name="name" required maxLength={200} placeholder="Folder name" aria-label="Folder name" autoComplete="off" />
            <button>Create</button>
          </ActionForm>
        </details>
      )}
      {canEdit && folder && (
        <details className="edit">
          <summary>Rename, move or delete this folder</summary>
          <div className="fields">
            <ActionForm action={renameFolder.bind(null, folder.id)} className="quick" key={folder.name}>
              <input name="name" required maxLength={200} defaultValue={folder.name} aria-label="Folder name" autoComplete="off" />
              <button>Rename</button>
            </ActionForm>
            <ActionForm action={moveFolder.bind(null, folder.id)} className="quick">
              <select name="to" aria-label="Move to">
                <PlaceOptions places={places.filter((x) => x.id !== folder.id)} />
              </select>
              <button>Move</button>
            </ActionForm>
            <ActionButton action={deleteFolder.bind(null, folder.id, up)} className="quiet danger" confirm={`Delete “${folder.name}” and everything in it, folders inside it included? This can't be undone.`}>
              Delete folder
            </ActionButton>
          </div>
        </details>
      )}
      <p className="under">The workspace&apos;s files take up {bytes(used)}, earlier versions included.</p>
    </div>
  );
}
