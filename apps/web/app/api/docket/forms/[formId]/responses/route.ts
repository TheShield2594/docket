import { AccessDenied } from "@platform/auth";
import { InboxError } from "@platform/docket/server";
import { currentSession, inbox } from "@/lib/platform";

/** Downloads a form's responses: `?format=csv|json`, plus the inbox's `group`, `assignee`, `q` and `late` filters. */
export async function GET(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const search = new URL(request.url).searchParams;
  const format = search.get("format") ?? "csv";
  if (format !== "csv" && format !== "json") return new Response("Choose csv or json.", { status: 400 });
  try {
    const out = await inbox().exportResponses(await currentSession(), formId, format, {
      group: search.get("group") || "all",
      assignee: search.get("assignee") || undefined,
      q: search.get("q") || undefined,
      late: search.get("late") === "1",
    });
    return new Response(out.body, {
      headers: {
        "Content-Type": out.contentType,
        "Content-Disposition": `attachment; filename="${out.filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof InboxError && e.code === "not_found") return new Response(e.message, { status: 404 });
    throw e;
  }
}
