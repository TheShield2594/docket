import { AccessDenied } from "@platform/auth";
import { LIMITS } from "@platform/team/model";
import { TeamError } from "@platform/team/server";
import { currentSession, team } from "@/lib/platform";

type Context = { params: Promise<{ noteId: string }> };
const noStore = { "Cache-Control": "private, no-store" };

function problem(e: unknown): Response {
  if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
  if (e instanceof TeamError) return new Response(e.message, { status: e.code === "not_found" ? 404 : 400 });
  throw e;
}

/** Edits after `?since=`, as one Yjs update. `X-Note-Seq` says how far that goes. */
export async function GET(request: Request, { params }: Context) {
  const since = Number(new URL(request.url).searchParams.get("since") ?? 0);
  try {
    const { seq, update } = await team().notes.pull(await currentSession(), (await params).noteId, Number.isSafeInteger(since) && since > 0 ? since : 0);
    return new Response(update ? Buffer.from(update) : null, { status: update ? 200 : 204, headers: { ...noStore, "X-Note-Seq": String(seq), "Content-Type": "application/octet-stream" } });
  } catch (e) {
    return problem(e);
  }
}

/** Saves an edit, or with `?presence` passes on a cursor. The content type keeps other sites' forms out. */
export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("content-type") !== "application/octet-stream") return new Response("Send a Yjs update.", { status: 415 });
  if (Number(request.headers.get("content-length") ?? 0) > LIMITS.noteUpdate) return new Response("That change is too large.", { status: 413 });
  const { noteId } = await params;
  try {
    const session = await currentSession();
    const body = new Uint8Array(await request.arrayBuffer());
    if (new URL(request.url).searchParams.has("presence")) {
      await team().notes.presence(session, noteId, Buffer.from(body).toString("base64"));
      return new Response(null, { status: 204 });
    }
    return Response.json(await team().notes.push(session, noteId, body), { headers: noStore });
  } catch (e) {
    return problem(e);
  }
}
