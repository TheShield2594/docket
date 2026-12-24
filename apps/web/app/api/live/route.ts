import { eventStream } from "@/lib/event-stream";
import { currentSession, live } from "@/lib/platform";

export const dynamic = "force-dynamic";

/** Server-sent events: what changed, as IDs only. Pages then re-read what they're allowed to see. */
export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  return eventStream(request, (send) => live().subscribe(session, (e) => send(`data: ${JSON.stringify(e)}\n\n`)));
}
