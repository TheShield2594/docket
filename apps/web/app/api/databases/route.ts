import { currentSession, team } from "@/lib/platform";

/** Every database and its views, for choosing one to show in a note. */
export async function GET() {
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  return Response.json(await team().databases.choices(session), { headers: { "Cache-Control": "private, no-store" } });
}
