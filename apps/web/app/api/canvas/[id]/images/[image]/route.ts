import { Readable } from "node:stream";
import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";
import { currentSession, storage, team } from "@/lib/platform";

/** A picture on a canvas, for people who can see that canvas. Only ever a kind of picture that can't do anything. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; image: string }> }) {
  const { id, image } = await params;
  try {
    const found = await team().files.canvasImage(await currentSession(), id, image);
    const object = await storage().getObject(found.storageKey);
    if (!object) return new Response("The image is missing from storage.", { status: 404 });
    return new Response(Readable.toWeb(object.body) as ReadableStream, {
      headers: { "Content-Type": found.mimeType, "Content-Length": String(found.size), "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: 404 });
    throw e;
  }
}
