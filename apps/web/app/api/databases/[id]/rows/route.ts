import { AccessDenied } from "@platform/auth";
import { currentSession, team } from "@/lib/platform";

/** Rows of a database to choose from, by name. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await currentSession();
    if (!session) return new Response("Sign in to continue.", { status: 401 });
    const rows = await team().databases.named(session, (await params).id, (new URL(request.url).searchParams.get("q") ?? "").slice(0, 200));
    return Response.json(rows, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    throw e;
  }
}
