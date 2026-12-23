import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { messageOf } from "@/lib/guard";
import { SIGN_IN_COOKIE } from "@/lib/mail";
import { currentSession, team } from "@/lib/platform";

/** Where Google and Microsoft send people back to after signing in to their mail. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const jar = await cookies();
  const ticket = jar.get(SIGN_IN_COOKIE)?.value;
  jar.delete({ name: SIGN_IN_COOKIE, path: "/api/mail/oauth" });
  const session = await currentSession();
  if (!session) redirect("/dev/sign-in");
  let to = "/mail/settings?connected=1";
  try {
    await team().mail.finishSignIn(session, ticket, { state: q.get("state"), code: q.get("code"), error: q.get("error") });
  } catch (e) {
    to = `/mail/settings?problem=${encodeURIComponent(messageOf(e))}`;
  }
  redirect(to);
}
