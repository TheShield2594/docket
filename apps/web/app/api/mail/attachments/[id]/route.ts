import { Readable } from "node:stream";
import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";
import { currentSession, storage, team } from "@/lib/platform";
import { answer } from "@/lib/upload";

/** Downloads a mail attachment. Never shown inline, so a file from outside can't run in someone's session. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const file = await team().mail.attachment(await currentSession(), (await params).id);
    const object = await storage().getObject(file.storageKey);
    if (!object) return new Response("The file is missing from storage.", { status: 404 });
    return new Response(Readable.toWeb(object.body) as ReadableStream, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(file.size),
        "Content-Disposition": `attachment; filename="${file.name.replace(/[^\w.\- ]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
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

/** Takes back a file added to a message that wasn't sent. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return answer(async () => {
    await team().mail.detach(await currentSession(), [id]);
    return {};
  });
}
