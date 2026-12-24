import { TeamError } from "@platform/team/server";
import { browserName } from "@/lib/browser-name";
import { currentSession, team } from "@/lib/platform";
import { rememberDevice, thisDevice } from "@/lib/push-device";

type Session = NonNullable<Awaited<ReturnType<typeof currentSession>>>;
const text = (v: unknown, max = 2000): string => (typeof v === "string" ? v.slice(0, max) : "");
const off = () => new Response("Notifications are off in this browser.", { status: 410, headers: { "Cache-Control": "no-store" } });

/** The service worker asks before it shows anything, whether notifications are still on here. It needs no database. */
export async function GET() {
  return (await thisDevice()) ? new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } }) : off();
}

async function change(request: Request, run: (s: Session, browser: { endpoint: string; p256dh: string; auth: string }, tz: string) => Promise<Response | void>) {
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  // Other sites can't send this type without asking first.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response("Send JSON.", { status: 415 });
  const body = (await request.json().catch(() => null)) as { subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }; tz?: unknown } | null;
  const { endpoint, keys } = body?.subscription ?? {};
  try {
    return (await run(session, { endpoint: text(endpoint), p256dh: text(keys?.p256dh, 200), auth: text(keys?.auth, 100) }, text(body?.tz, 100))) ?? new Response(null, { status: 204 });
  } catch (e) {
    if (e instanceof TeamError) return e.code === "not_found" ? off() : new Response(e.message, { status: 400 });
    throw e;
  }
}

/** Turns notifications on in this browser. Only after someone pressed the button. */
export const POST = (request: Request) =>
  change(request, async (s, browser, tz) => {
    const id = await team().notices.addDevice(s, { ...browser, tz, label: browserName(request.headers.get("user-agent") ?? "") });
    await rememberDevice(id, s.user.id);
  });

/** The browser changed its address for them by itself. Doesn't turn anything on. */
export const PUT = (request: Request) =>
  change(request, async (s, browser) => {
    const id = await thisDevice();
    if (!id) return off();
    await team().notices.renewDevice(s, id, browser);
  });
