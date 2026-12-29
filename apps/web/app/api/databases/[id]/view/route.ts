import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";
import { auth, currentSession, team } from "@/lib/platform";
import type { EmbeddedView } from "@/lib/embed";
import { dayOf } from "@/lib/dates";
import { timeZone } from "@/lib/time";
import { viewFrom } from "@/lib/view";

const MOST = 100;

/** The start of a view, as the person asking may see it, for showing in a note. Takes the same address parameters as the database's page. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const q = new URL(request.url).searchParams;
  const search = Object.fromEntries([...new Set(q.keys())].map((k) => [k, q.getAll(k)]));
  const viewId = q.get("view") ?? undefined;
  const tz = await timeZone();
  try {
    const session = await currentSession();
    if (!session) return new Response("Sign in to continue.", { status: 401 });
    const v = await team().databases.open(session, (await params).id, { viewId, config: viewFrom(search), today: dayOf(new Date(), tz), tz });
    const rows = v.rows.slice(0, MOST);
    const people = auth().listWorkspaceMembers(session.workspaceId).map((m) => ({ id: m.user.id, name: m.user.name }));
    const body: EmbeddedView = { name: v.database.name, view: v.view?.name ?? null, lostView: !!viewId && !v.view, fields: v.database.fields, config: v.config, rows, groups: v.groups, refs: v.refs, total: v.total, more: v.pages > 1 || v.rows.length > rows.length, people, canEdit: v.canChange && auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer", isPrivate: v.database.isPrivate };
    return Response.json(body, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: 404 });
    throw e;
  }
}
