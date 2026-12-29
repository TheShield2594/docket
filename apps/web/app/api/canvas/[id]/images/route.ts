import { CANVAS_LIMITS } from "@platform/team/canvas";
import { currentSession, team } from "@/lib/platform";
import { answer, json, readBody } from "@/lib/upload";

/** Keeps a picture for a canvas. The body is the picture itself. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await currentSession();
  if (!session) return json({ error: "Sign in to continue." }, 401);
  const bytes = await readBody(request, CANVAS_LIMITS.image);
  if (!bytes) return json({ error: `That image is too big. It can be up to ${CANVAS_LIMITS.image / 1_000_000} MB.` }, 413);
  const { id } = await params;
  return answer(() => team().files.addCanvasImage(session, id, bytes));
}
