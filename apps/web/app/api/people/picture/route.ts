import { newId } from "@platform/core";
import { sniffType } from "@platform/storage";
import { AccessDenied, AccountError } from "@platform/auth";
import { revalidatePath } from "next/cache";
import { PICTURE_MAX, PICTURE_TYPES, pictureKey } from "@/lib/picture";
import { currentSession, mustHaveAccounts, storage } from "@/lib/platform";
import { json, readBody } from "@/lib/upload";

/** Sets the signed-in person's own picture, or with `?of=workspace` the workspace's logo, for admins. The body is the picture. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return json({ error: "Sign in to continue." }, 401);
  const logo = new URL(request.url).searchParams.get("of") === "workspace";
  const bytes = await readBody(request, PICTURE_MAX);
  if (!bytes) return json({ error: "That picture is too big." }, 413);
  const mimeType = sniffType(bytes);
  if (!mimeType || !PICTURE_TYPES.includes(mimeType)) return json({ error: "Choose a JPEG, PNG or WebP picture." }, 400);
  const id = newId("pic");
  try {
    const accounts = mustHaveAccounts();
    await storage().putObject(pictureKey(id), bytes, { mimeType, size: bytes.byteLength });
    const had = logo ? accounts.setWorkspace(session, { logo: id }) : accounts.setPicture(session, id);
    if (had) await storage().deleteObject(pictureKey(had));
  } catch (e) {
    await storage().deleteObject(pictureKey(id));
    if (e instanceof AccessDenied) return json({ error: e.message }, 403);
    if (e instanceof AccountError) return json({ error: e.message }, 400);
    throw e;
  }
  revalidatePath("/", "layout");
  return json({ id });
}
