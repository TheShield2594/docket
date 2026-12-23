import { AccessDenied } from "@platform/auth";
import { currentSession, team } from "@/lib/platform";

/** The things asked for with `?ref=kind:id`, as this person may see them. What they can't see is left out. */
export async function GET(request: Request) {
  const pointers = new URL(request.url).searchParams.getAll("ref").slice(0, 200).flatMap((r) => {
    const [kind, id] = r.split(":");
    return kind && id ? [{ kind, id }] : [];
  });
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  try {
    return Response.json(Object.fromEntries(await team().resolve(session, pointers)), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    throw e;
  }
}
