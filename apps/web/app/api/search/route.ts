import { AccessDenied } from "@platform/auth";
import { currentSession, team } from "@/lib/platform";

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  try {
    return Response.json(await team().search(await currentSession(), q), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    throw e;
  }
}
