import { AccessDenied } from "@platform/auth";
import { FormError } from "@platform/docket/server";
import { blocks, currentSession, formsService } from "@/lib/platform";

/** A form as JSON: the draft, or with `?version=` a published one. `?blocks` puts the workspace's blocks in the file too. */
export async function GET(request: Request, { params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const url = new URL(request.url);
  const raw = url.searchParams.get("version");
  const version = raw === null ? undefined : Number(raw);
  if (version !== undefined && !(Number.isInteger(version) && version >= 1)) return new Response("Unknown version.", { status: 400 });
  try {
    const session = await currentSession();
    const { filename, json: form } = await formsService().exportJson(session, formId, version);
    const json = url.searchParams.has("blocks") ? JSON.stringify({ ...JSON.parse(form), blocks: await blocks().exportAll(session) }, null, 2) : form;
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
