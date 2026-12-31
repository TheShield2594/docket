import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";
import { currentSession, team } from "@/lib/platform";

/** Passes on that someone is typing. Not an action: those wait for each other, and this mustn't hold up the message itself. */
export async function POST(request: Request) {
  // Other sites' forms can't send this type.
  if (request.headers.get("content-type") !== "application/json") return new Response("Send JSON.", { status: 415 });
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  const { channel, thread } = ((await request.json().catch(() => null)) ?? {}) as { channel?: unknown; thread?: unknown };
  if (typeof channel !== "string") return new Response("Say where.", { status: 400 });
  try {
    await team().chat.typing(session, channel, typeof thread === "string" ? thread : undefined);
    return new Response(null, { status: 204 });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: e.code === "not_found" ? 404 : 400 });
    throw e;
  }
}
