import { LIMITS } from "@platform/team/model";
import { currentSession, team } from "@/lib/platform";
import { answer, json, readBody } from "@/lib/upload";

/** Adds a file. The body is the file itself; its name and place are in the address. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return json({ error: "Sign in to continue." }, 401);
  const q = new URL(request.url).searchParams;
  const bytes = await readBody(request, LIMITS.file);
  if (!bytes) return json({ error: `That file is too big. Files can be up to ${LIMITS.file / 1_000_000} MB.` }, 413);
  return answer(async () => {
    const { file, overLimit } = await team().files.upload(session, { name: q.get("name") ?? "", bytes, folderId: q.get("folder") ?? undefined, home: q.get("home") ?? undefined, noteId: q.get("note") ?? undefined, rowId: q.get("row") ?? undefined, taskId: q.get("task") ?? undefined });
    return { id: file.id, name: file.name, overLimit };
  });
}
