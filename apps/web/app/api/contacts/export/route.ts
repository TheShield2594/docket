import { AccessDenied } from "@platform/auth";
import { crmViewFrom } from "@platform/team/crm";
import { TeamError } from "@platform/team/server";
import { currentSession, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

/** The contacts being looked at, or the ones chosen, as CSV or vCard. Takes the same address parameters as the page. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const ids = q.getAll("id");
  try {
    const { name, mime, text } = await team().contacts.exportFile(await currentSession(), q.get("format") === "vcf" ? "vcf" : "csv", crmViewFrom(ids.length ? {} : Object.fromEntries(q)), { tz: await timeZone(), ids: ids.length ? ids : undefined });
    return new Response(text, { headers: { "Content-Type": `${mime}; charset=utf-8`, "Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: 404 });
    throw e;
  }
}
