import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";
import { currentSession, team } from "@/lib/platform";
import { dayOf } from "@/lib/dates";
import { timeZone } from "@/lib/time";
import { viewFrom } from "@/lib/view";

/** The rows being looked at, as CSV. Takes the same address parameters as the page. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const q = new URL(request.url).searchParams;
  const search = Object.fromEntries([...new Set(q.keys())].map((k) => [k, q.getAll(k)]));
  const tz = await timeZone();
  try {
    const { name, csv } = await team().databases.exportCsv(await currentSession(), (await params).id, { viewId: q.get("view") ?? undefined, config: viewFrom(search), today: dayOf(new Date(), tz), tz });
    return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: 404 });
    throw e;
  }
}
