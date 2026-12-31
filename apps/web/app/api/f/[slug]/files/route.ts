import { MAX_UPLOAD_BYTES, findPublishedForm, spam, UploadError } from "@platform/docket/server";
import { db, spamGuard, uploads, visitorIp } from "@/lib/platform";

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });

/** A respondent uploads one file for a file question. No account needed. */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_UPLOAD_BYTES + 64 * 1024) return json({ error: "That file is too big to upload." }, 413);

  const form = await findPublishedForm(db(), slug);
  if (!form || form.closed) return json({ error: "This form isn't taking responses." }, 404);

  const key = spam.visitorKey(spamGuard.secret(), form.id, await visitorIp());
  const limit = await spamGuard.uploads.hit(key, 60);
  if (!limit.allowed) {
    return json({ error: "Too many uploads from this connection. Wait a while and try again." }, 429, { "Retry-After": String(limit.retryAfterSeconds) });
  }

  const asked = Number(new URL(request.url).searchParams.get("version") ?? "");
  const version = Number.isSafeInteger(asked) && asked > 0 && asked < 2 ** 31 ? asked : undefined;
  let data: FormData;
  try {
    data = await request.formData();
  } catch {
    return json({ error: "The upload didn't arrive complete. Try again." }, 400);
  }
  const file = data.get("file");
  const fieldId = data.get("fieldId");
  if (!(file instanceof File) || typeof fieldId !== "string") return json({ error: "Choose a file to upload." }, 400);

  try {
    const ref = await uploads().upload({ slug, fieldId, version, name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
    return json(ref, 201);
  } catch (e) {
    if (e instanceof UploadError) return json({ error: e.message, code: e.code }, e.code === "form_unavailable" ? 404 : 400);
    throw e;
  }
}
