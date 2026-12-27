import { AccessDenied } from "@platform/auth";
import { currentSession, team } from "@/lib/platform";

/** Rows of a database to choose from, by name, without those linked to `row` already. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await currentSession();
    if (!session) return new Response("Sign in to continue.", { status: 401 });
    const p = new URL(request.url).searchParams;
    const [row, relation] = [p.get("row"), p.get("relation")];
    const rows = await team().databases.named(session, (await params).id, (p.get("q") ?? "").slice(0, 200), row && relation ? { row, relation, side: p.get("side") === "b" ? "b" : "a" } : undefined);
    return Response.json(rows, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    throw e;
  }
}
