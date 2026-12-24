import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";
import { currentSession, team } from "@/lib/platform";

/** What a note said in an earlier version. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
  const { id, versionId } = await params;
  try {
    const { text } = await team().notes.version(await currentSession(), id, versionId);
    return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: 404 });
    throw e;
  }
}
