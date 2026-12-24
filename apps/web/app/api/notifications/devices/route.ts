import { TeamError } from "@platform/team/server";
import { browserName } from "@/lib/browser-name";
import { currentSession, team } from "@/lib/platform";
import { rememberDevice } from "@/lib/push-device";

const text = (v: unknown, max = 2000): string => (typeof v === "string" ? v.slice(0, max) : "");

/** Turns notifications on in this browser, or says it has a new address for them. Called by the settings page and the service worker. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  // Other sites can't send this type without asking first.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response("Send JSON.", { status: 415 });
  const body = (await request.json().catch(() => null)) as { subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }; tz?: unknown; replaces?: unknown } | null;
  try {
    const { endpoint, keys } = body?.subscription ?? {};
    const id = await team().notices.addDevice(session, { endpoint: text(endpoint), p256dh: text(keys?.p256dh, 200), auth: text(keys?.auth, 100), tz: text(body?.tz, 100), replaces: text(body?.replaces) || undefined, label: browserName(request.headers.get("user-agent") ?? "") });
    await rememberDevice(id);
    return new Response(null, { status: 204 });
  } catch (e) {
    if (e instanceof TeamError) return new Response(e.message, { status: 400 });
    throw e;
  }
}
