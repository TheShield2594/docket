import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { messageOf } from "@/lib/guard";
import { CALENDAR_COOKIE } from "@/lib/mail";
import { currentSession, team } from "@/lib/platform";

/** Where Google and Microsoft send people back to after signing in to their calendar. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const jar = await cookies();
  const ticket = jar.get(CALENDAR_COOKIE)?.value;
  jar.delete({ name: CALENDAR_COOKIE, path: "/api/calendar/oauth" });
  const session = await currentSession();
  if (!session) redirect("/dev/sign-in");
  let to = "/calendar/settings?connected=1";
  try {
    await team().calendars.finishSignIn(session, ticket, { state: q.get("state"), code: q.get("code"), error: q.get("error") });
    after(() => team().calendars.sync(session));
  } catch (e) {
    to = `/calendar/settings?problem=${encodeURIComponent(messageOf(e))}`;
  }
  redirect(to);
}
