import { findPublishedForm, spam } from "@platform/docket/server";
import { db, spamGuard, visitorIp } from "@/lib/platform";

/** A proof-of-work challenge for forms that use one. */
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const form = await findPublishedForm(db(), (await params).slug);
  if (!form || form.closed || form.definition.settings.spam.captcha !== "altcha") return new Response("Not found.", { status: 404 });
  const key = spam.visitorKey(spamGuard.secret(), form.id, await visitorIp());
  if (!(await spamGuard.challenges.hit(key, 120)).allowed) return new Response("Too many requests.", { status: 429 });
  return Response.json(spam.createChallenge(spamGuard.secret()), { headers: { "Cache-Control": "no-store" } });
}
