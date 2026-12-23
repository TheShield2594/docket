import { LIMITS } from "@platform/team/model";
import { currentSession, team } from "@/lib/platform";
import { answer, json, readBody } from "@/lib/upload";

/** Keeps a file for a message someone is writing. The body is the file itself; its name is in the address. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return json({ error: "Sign in to continue." }, 401);
  const bytes = await readBody(request, LIMITS.attachment);
  if (!bytes) return json({ error: `That file is too big. A message can carry ${LIMITS.attachment / 1_000_000} MB.` }, 413);
  return answer(() => team().mail.attach(session, new URL(request.url).searchParams.get("name") ?? "", bytes));
}
