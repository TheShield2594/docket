import { Readable } from "node:stream";
import { AccessDenied } from "@platform/auth";
import { isPreviewable, LIMITS } from "@platform/team/model";
import { TeamError } from "@platform/team/server";
import { currentSession, storage, team } from "@/lib/platform";
import { answer, json, readBody } from "@/lib/upload";

type Context = { params: Promise<{ id: string }> };

/**
 * A file, for people who may see it. It's a download unless `view` is asked for
 * and the content is known to be an image or a PDF. Anything else, HTML and SVG
 * above all, never opens on this address, where it could act as the person viewing it.
 */
export async function GET(request: Request, { params }: Context) {
  const q = new URL(request.url).searchParams;
  const number = q.has("version") ? Number(q.get("version")) : undefined;
  if (number !== undefined && !(Number.isInteger(number) && number > 0 && number < 2 ** 31)) return new Response("Unknown version.", { status: 400 });
  try {
    const file = await team().files.content(await currentSession(), (await params).id, number);
    const object = await storage().getObject(file.storageKey);
    if (!object) return new Response("The file is missing from storage.", { status: 404 });
    const show = q.has("view") && isPreviewable(file.mimeType);
    return new Response(Readable.toWeb(object.body) as ReadableStream, {
      headers: {
        "Content-Type": show ? file.mimeType : "application/octet-stream",
        "Content-Length": String(file.size),
        "Content-Disposition": `${show ? "inline" : "attachment"}; filename="${file.name.replace(/[^\w.\- ]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        // A second lock: even if a browser took it for a page, nothing in it could load or run.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: 404 });
    throw e;
  }
}

/** Adds a new version. The body is the file itself. */
export async function POST(request: Request, { params }: Context) {
  const session = await currentSession();
  if (!session) return json({ error: "Sign in to continue." }, 401);
  const bytes = await readBody(request, LIMITS.file);
  if (!bytes) return json({ error: `That file is too big. Files can be up to ${LIMITS.file / 1_000_000} MB.` }, 413);
  const { id } = await params;
  return answer(() => team().files.addVersion(session, id, bytes));
}
