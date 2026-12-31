import { AccessDenied } from "@platform/auth";
import { currentSession, team } from "@/lib/platform";

/** Who is active now, by ID. */
export async function GET() {
  try {
    return Response.json(await team().presence.online(await currentSession()), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    throw e;
  }
}
