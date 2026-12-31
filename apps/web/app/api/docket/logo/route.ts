import { AccessDenied } from "@platform/auth";
import { LogoError, MAX_LOGO_BYTES } from "@platform/docket/server";
import { currentSession, logos } from "@/lib/platform";
import { json, readBody } from "@/lib/upload";

/** Keeps a logo for the workspace's forms. The body is the picture. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return json({ error: "Sign in to continue." }, 401);
  const bytes = await readBody(request, MAX_LOGO_BYTES);
  if (!bytes) return json({ error: "That logo is bigger than 512 KB. Choose a smaller one." }, 413);
  try {
    return json(await logos().add(session, bytes), 201);
  } catch (e) {
    if (e instanceof AccessDenied) return json({ error: e.message }, 403);
    if (e instanceof LogoError) return json({ error: e.message }, 400);
    throw e;
  }
}
