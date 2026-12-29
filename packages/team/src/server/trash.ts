/**
 * The trash: notes, canvases, databases, rows, files and folders someone deleted. They're out
 * of sight everywhere else, but kept as they were, so putting one back brings
 * its links, discussion and place with it. Who could delete a thing can put it
 * back or delete it for good. After `TRASH_DAYS` the worker does the latter.
 */
import type { Session } from "@platform/auth";
import { trashCutoff } from "../trash-rules";
import { TeamError } from "./core";
import type { createDatabases } from "./databases";
import type { createFiles } from "./files";
import type { createCanvases, createNotes } from "./notes";

export interface Trashed {
  kind: "note" | "canvas" | "database" | "row" | "file" | "folder";
  id: string;
  title: string;
  /** The database a row is from. */
  where?: string | undefined;
  isPrivate: boolean;
  deletedAt: Date;
  deletedByName: string | null;
  /** How many notes, or things in a folder, inside it went too. */
  along: number;
}

export function createTrash({ notes, canvases, databases, files }: { files: ReturnType<typeof createFiles>; notes: ReturnType<typeof createNotes>; canvases: ReturnType<typeof createCanvases>; databases: ReturnType<typeof createDatabases> }) {
  /** `kind` comes from a page, so it can be anything. */
  const where = (kind: string) => {
    const doc = kind === "note" ? notes : kind === "canvas" ? canvases : null;
    if (doc) return { putBack: doc.putBack, erase: doc.erase };
    if (kind === "file") return { putBack: files.putBack, erase: files.erase };
    if (kind === "folder") return { putBack: files.putBackFolder, erase: files.eraseFolder };
    if (kind !== "database" && kind !== "row") throw new TeamError("invalid", "That can't be in the trash.");
    return { putBack: (s: Session | null, id: string) => databases.putBack(s, kind, id), erase: (s: Session | null, id: string) => databases.erase(s, kind, id) };
  };
  return {
    /** What this person may put back, the latest first. */
    async list(session: Session | null): Promise<Trashed[]> {
      const all = await Promise.all([notes.trashed(session), canvases.trashed(session), databases.trashed(session), files.trashed(session)]);
      return all.flat().sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime());
    },
    putBack: async (session: Session | null, kind: string, id: string): Promise<void> => where(kind).putBack(session, id),
    erase: async (session: Session | null, kind: string, id: string): Promise<void> => where(kind).erase(session, id),
    /** Deletes for good what has been here long enough. */
    async tidy(now = new Date()): Promise<void> {
      const before = trashCutoff(now);
      for (const app of [notes, canvases, databases, files]) await app.sweep(before);
    },
  };
}
