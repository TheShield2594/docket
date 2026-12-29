import { AccessDenied } from "@platform/auth";
import { currentSession, team } from "@/lib/platform";

/** Saved prompts, for the command palette. None while the assistant is off. */
export async function GET() {
  try {
    const session = await currentSession();
    const { assistant } = team();
    const prompts = (await assistant.status(session)).enabled ? await assistant.prompts(session) : [];
    return Response.json(prompts.map(({ id, name, shared }) => ({ id, name, shared })), { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    throw e;
  }
}
