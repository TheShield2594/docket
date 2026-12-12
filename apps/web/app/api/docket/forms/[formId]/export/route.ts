import { AccessDenied } from "@platform/auth";
import { FormError } from "@platform/docket/server";
import { currentSession, formsService } from "@/lib/platform";

export async function GET(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const raw = new URL(request.url).searchParams.get("version");
  const version = raw === null ? undefined : Number(raw);
  if (version !== undefined && !(Number.isInteger(version) && version >= 1)) return new Response("Unknown version.", { status: 400 });
  try {
    const { filename, json } = await formsService().exportJson(await currentSession(), formId, version);
    return new Response(json, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof FormError && e.code === "not_found") return new Response(e.message, { status: 404 });
    throw e;
  }
}
