import { Readable } from "node:stream";
import { isPicture, pictureKey } from "@/lib/picture";
import { currentSession, storage, workspace } from "@/lib/platform";

/** Someone's picture, for anyone signed in, or the workspace's logo, which the sign-in page shows too. Its address changes when the picture does, so browsers can keep it. */
export async function GET(_: Request, { params }: { params: Promise<{ picture: string }> }) {
  const { picture } = await params;
  if (picture !== workspace().logo && !(await currentSession())) return new Response("Sign in to continue.", { status: 401 });
  const object = isPicture(picture) ? await storage().getObject(pictureKey(picture)) : null;
  if (!object) return new Response("There's no such picture.", { status: 404 });
  return new Response(Readable.toWeb(object.body) as ReadableStream, {
    headers: { "Content-Type": object.meta.mimeType, "Content-Length": String(object.meta.size), "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=604800, immutable" },
  });
}
