import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";
import { currentSession, team } from "@/lib/platform";

const DOING = ["looking", "writing", "gone"] as const;

/** Passes on that someone has a shared conversation open. The content type keeps other sites' forms out. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  if (request.headers.get("content-type") !== "application/json") return new Response("Send JSON.", { status: 415 });
  const body = (await request.json().catch(() => null)) as { doing?: unknown; tab?: unknown } | null;
  const doing = DOING.find((d) => d === body?.doing);
  if (!doing) return new Response("Say what you're doing.", { status: 400 });
  try {
    await team().mail.here(session, (await params).id, doing, typeof body?.tab === "string" ? body.tab : "");
    return new Response(null, { status: 204 });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: e.code === "not_found" ? 404 : 400 });
    throw e;
  }
}
