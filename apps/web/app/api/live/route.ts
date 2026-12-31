import { eventStream } from "@/lib/event-stream";
import { SESSION_COOKIE } from "@platform/auth";
import { cookies } from "next/headers";
import { accounts, auth, currentSession, live, team } from "@/lib/platform";

export const dynamic = "force-dynamic";

/** Server-sent events: what changed, as IDs only. Pages then re-read what they're allowed to see. */
export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  try {
    accounts()?.touch(session);
  } catch (e) {
    // Only says when they were last here.
    console.error("Couldn't note that a session is in use:", e);
  }
  // Open pages are how others know someone is here. The page works without it.
  const here = () => team().presence.here(session).catch((e: unknown) => console.error("Couldn't note that someone is here:", e));
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value;
  return eventStream(
    request,
    async (send) => {
      const stop = await live().subscribe(session, (e) => send(`data: ${JSON.stringify(e)}\n\n`));
      // Not waited for: nothing that happens meanwhile may be missed.
      void here();
      return stop;
    },
    // Ends once they're signed out elsewhere, or removed.
    async () => {
      if (!auth().sessionFromCookie(cookie)) throw new Error("Signed out.");
      await here();
    },
  );
}
