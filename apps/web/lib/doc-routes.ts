/** The API of a kind of document people edit together: notes, canvases and the pages of database rows. */
import { AccessDenied } from "@platform/auth";
import { LIMITS } from "@platform/team/model";
import { TeamError } from "@platform/team/server";
import { currentSession, type team } from "./platform";

type Context = { params: Promise<{ id: string }> };
const noStore = { "Cache-Control": "private, no-store" };

function problem(e: unknown): Response {
  if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
  if (e instanceof TeamError) return new Response(e.message, { status: e.code === "not_found" ? 404 : 400 });
  throw e;
}

export function docRoutes(service: () => Pick<ReturnType<typeof team>["notes"], "pull" | "push" | "presence">) {
  /** Edits after `?since=`, as one Yjs update. `X-Doc-Seq` says how far that goes. */
  async function GET(request: Request, { params }: Context) {
    const since = Number(new URL(request.url).searchParams.get("since") ?? 0);
    try {
      const { seq, update } = await service().pull(await currentSession(), (await params).id, Number.isSafeInteger(since) && since > 0 ? since : 0);
      return new Response(update ? Buffer.from(update) : null, { status: update ? 200 : 204, headers: { ...noStore, "X-Doc-Seq": String(seq), "Content-Type": "application/octet-stream" } });
    } catch (e) {
      return problem(e);
    }
  }

  /** Saves an edit, or with `?presence` passes on a cursor. The content type keeps other sites' forms out. */
  async function POST(request: Request, { params }: Context) {
    if (request.headers.get("content-type") !== "application/octet-stream") return new Response("Send a Yjs update.", { status: 415 });
    if (Number(request.headers.get("content-length") ?? 0) > LIMITS.noteUpdate) return new Response("That change is too large.", { status: 413 });
    const { id } = await params;
    try {
      const session = await currentSession();
      const body = new Uint8Array(await request.arrayBuffer());
      if (new URL(request.url).searchParams.has("presence")) {
        await service().presence(session, id, Buffer.from(body).toString("base64"));
        return new Response(null, { status: 204 });
      }
      return Response.json(await service().push(session, id, body), { headers: noStore });
    } catch (e) {
      return problem(e);
    }
  }

  return { GET, POST };
}
