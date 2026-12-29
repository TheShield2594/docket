import { FILE_SORTS, isFileSort, type FileSort } from "@platform/team/file-kind";
import { TRASH_DAYS } from "@platform/team/model";
import type { FileSpace } from "@platform/team/server";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { UploadArea } from "@/components/upload";
import { bytes } from "@/lib/bytes";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { setFavourite } from "../inbox/actions";
import { Chooser } from "./chooser";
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
  const show = p.show === "starred" || p.show === "recent" ? p.show : undefined;
  const sort = isFileSort(p.sort) ? p.sort : undefined;
  const down = p.desc === "1";
  const [list, favourites, places, used, tz] = await Promise.all([orNotFound(team().files.list(session, { folderId: p.folder, space: wanted, show, q: p.q, sort, desc: down })), team().favourites.list(session), team().files.places(session), team().files.used(session), timeZone()]);
  const clock = await hourClock();
  const { space, folder, path, folders, files } = list;
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const root = space === "shared" ? "/files" : `/files?space=${space}`;
  const up = path.length > 1 ? `/files?folder=${path.at(-2)!.id}` : root;

  const starred = new Set(favourites.map((f) => `${f.kind}:${f.id}`));
  const star = (kind: "file" | "folder", id: string, name: string) => {
    const on = starred.has(`${kind}:${id}`);
    return (
      <ActionButton action={setFavourite.bind(null, { kind, id }, !on)} className="quiet" aria-pressed={on} aria-label={`Star ${name}`} title={on ? "Take off its star" : "Star it. It's kept in your sidebar too."}>
        {on ? "★" : "☆"}
      </ActionButton>
    );
  };
  /** The same list, sorted another way. Choosing the same way again turns it round. */
  const now = sort ?? (show === "recent" ? undefined : "name");
  const sorted = (by: FileSort) => {
    const q = new URLSearchParams(Object.entries({ folder: p.folder, space: p.space, show, q: p.q }).flatMap(([k, v]) => (v ? [[k, v]] : [])));
    q.set("sort", by);
    if (by === now && !down) q.set("desc", "1");
    return `/files?${q}`;
  };
  const plain = !p.q && !show;
  const nothing = p.q ? "No files match that." : show === "starred" ? "No stars yet. Star files and folders to find them here and in your sidebar." : show === "recent" ? "Files you open or add show here. Only you see this list." : folder ? "This folder is empty." : EMPTY[space];
  const rows = (
    <>
      {folders.length + files.length === 0 ? (
        <div className="empty">
          <p>{nothing}</p>
        </div>
      ) : (
        <Chooser items={[...folders.map((f) => `folder:${f.id}`), ...files.map((f) => `file:${f.id}`)]} places={canEdit ? places.map(({ id, label }) => ({ id, label })) : null}>
        <nav className="sorts" aria-label="Sort by">
          {(Object.keys(FILE_SORTS) as FileSort[]).map((by) => {
            const on = by === now;
            return (
              <Link key={by} href={sorted(by)} aria-current={on ? "true" : undefined}>
                {FILE_SORTS[by]}
                {on && <span aria-label={down ? ", last first" : ", first first"}> {down ? "↓" : "↑"}</span>}
              </Link>
            );
          })}
        </nav>
        <ul className="rows">
          {folders.map((f) => (
            <li key={f.id} data-row className="row">
              <label className="row__pick">
                <input type="checkbox" name="item" value={`folder:${f.id}`} aria-label={`Choose: ${f.name}`} />
              </label>
              <span className="kind">folder</span>
              <Link href={`/files?folder=${f.id}`} className="row__main">
                <span className="row__line">
                  <strong>{f.name}</strong>
                </span>
              </Link>
              {star("folder", f.id, f.name)}
            </li>
          ))}
          {files.map((f) => (
            <li key={f.id} data-row className="row">
              <label className="row__pick">
                <input type="checkbox" name="item" value={`file:${f.id}`} aria-label={`Choose: ${f.name}`} />
              </label>
              <span className="kind">file</span>
              <Link href={`/files/${f.id}`} className="row__main">
                <span className="row__line">{f.name}</span>
                {f.says && <span className="row__sub">{f.says}</span>}
              </Link>
              {!plain && (f.ownerId || f.channelId) && <span className="kind">{f.ownerId ? "only you" : "private chat"}</span>}
              <span className="count">{bytes(f.size)}</span>
              <span className="row__who">{sort === "owner" ? f.createdByName : f.updatedByName}</span>
              <time dateTime={f.updatedAt.toISOString()} title={fullDate(f.updatedAt, tz, clock)}>
                {brief(f.updatedAt, tz, clock)}
              </time>
              {star("file", f.id, f.name)}
            </li>
          ))}
        </ul>
        </Chooser>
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
              <Link key={x.id} href={x.id === "shared" ? "/files" : `/files?space=${x.id}`} aria-current={plain && x.id === space ? "page" : undefined}>
                {x.label}
              </Link>
            ))}
            <Link href="/files?show=starred" aria-current={!p.q && show === "starred" ? "page" : undefined}>
              Starred
            </Link>
            <Link href="/files?show=recent" aria-current={!p.q && show === "recent" ? "page" : undefined}>
              Recent
            </Link>
          </nav>
        )}
        <form action="/files" role="search" className="push">
          <input type="search" name="q" defaultValue={p.q} placeholder="Search files" aria-label="Search names and contents of files" />
        </form>
      </header>
      {canEdit && plain && space !== "chats" ? (
        <UploadArea where={folder ? { folder: folder.id } : { home: space }}>{rows}</UploadArea>
      ) : (
        rows
      )}
      {canEdit && plain && space !== "chats" && (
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
            <ActionButton action={deleteFolder.bind(null, folder.id, up)} className="quiet danger" confirm={`Delete “${folder.name}” and everything in it, folders inside it included? You can put it back from the trash for ${TRASH_DAYS} days.`}>
              Delete folder
            </ActionButton>
          </div>
        </details>
      )}
      <p className="under">The workspace&apos;s files take up {bytes(used)}, earlier versions and what&apos;s in the trash included.</p>
    </div>
  );
}
