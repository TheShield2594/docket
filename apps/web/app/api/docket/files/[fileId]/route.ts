import { Readable } from "node:stream";
import { AccessDenied } from "@platform/auth";
import { InboxError } from "@platform/docket/server";
import { currentSession, inbox, storage } from "@/lib/platform";

/**
 * Downloads a file attached to a response. Only people in the response's
 * workspace can; it's always sent as a download, never shown inline, so an
 * uploaded HTML or SVG file can't run in the owner's session.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ fileId: string }> }) {
  const { fileId } = await params;
  try {
    const file = await inbox().file(await currentSession(), fileId);
    const object = await storage().getObject(file.storageKey);
    if (!object) return new Response("The file is missing from storage.", { status: 404 });
    const name = file.name.replace(/[^\w.\- ]+/g, "_");
    return new Response(Readable.toWeb(object.body) as ReadableStream, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(file.size),
        "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof InboxError) return new Response(e.message, { status: 404 });
    throw e;
  }
}
