import { Readable } from "node:stream";
import { AccessDenied } from "@platform/auth";
import { currentSession, logos } from "@/lib/platform";

/** One of the workspace's logos, for the builder's preview. */
export async function GET(_: Request, { params }: { params: Promise<{ fileId: string }> }) {
  try {
    const found = await logos().forOwner(await currentSession(), (await params).fileId);
    if (!found) return new Response("There's no logo here.", { status: 404 });
    return new Response(Readable.toWeb(found.body) as ReadableStream, { headers: { "Content-Type": found.mimeType, "Cache-Control": "private, max-age=31536000, immutable" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    throw e;
  }
}
