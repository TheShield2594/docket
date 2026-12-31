import { asksNotToBeCounted, findPublishedForm, spam } from "@platform/docket/server";
import { db, spamGuard, stats, visitorIp } from "@/lib/platform";

const done = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

/**
 * Counts how far someone got with a form. The page doesn't wait for the answer,
 * which never says whether it was counted. The visitor's address only makes a
 * key for the limit, as for sending a form.
 */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  if (asksNotToBeCounted(request.headers)) return done();
  // Other sites have no business reporting visits. Browsers say where a request is from.
  const from = request.headers.get("sec-fetch-site");
  if (from && from !== "same-origin") return done();
  const text = await request.text();
  if (text.length > 4096) return done();
  const form = await findPublishedForm(db(), (await params).slug);
  if (!form) return done();
  if (!(await spamGuard.visits.hit(spam.visitorKey(spamGuard.secret(), `visit ${form.id}`, await visitorIp()), 300)).allowed) return done();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return done();
  }
  await stats().count(form.id, body);
  return done();
}
