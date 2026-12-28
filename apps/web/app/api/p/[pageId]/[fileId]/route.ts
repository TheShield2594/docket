import { Readable } from "node:stream";
import { isImage } from "@platform/team/model";
import { TeamError } from "@platform/team/server";
import { storage, team } from "@/lib/platform";

/** An image in a published note, for anyone who has the note's address. */
export async function GET(_: Request, { params }: { params: Promise<{ pageId: string; fileId: string }> }) {
  const { pageId, fileId } = await params;
  try {
    const file = await team().publishing.image(pageId, fileId);
    const object = isImage(file.mimeType) ? await storage().getObject(file.storageKey) : null;
    if (!object) return new Response("Not found.", { status: 404 });
    return new Response(Readable.toWeb(object.body) as ReadableStream, {
      headers: { "Content-Type": file.mimeType, "Content-Length": String(file.size), "Content-Security-Policy": "default-src 'none'", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    if (e instanceof TeamError) return new Response("Not found.", { status: 404 });
    throw e;
  }
}
