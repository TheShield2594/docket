/** The API that gives what a note, or a row's page, said in an earlier version. */
import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";
import { currentSession, type team } from "./platform";

export const versionRoute = (service: () => Pick<ReturnType<typeof team>["notes"], "version">) =>
  async function GET(_: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
    const { id, versionId } = await params;
    try {
      const { text } = await service().version(await currentSession(), id, versionId);
      return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } });
    } catch (e) {
      if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
      if (e instanceof TeamError) return new Response(e.message, { status: 404 });
      throw e;
    }
  };
