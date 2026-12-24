import { originalCsp } from "@platform/team/server";
import { currentSession, team } from "@/lib/platform";
import { answer } from "@/lib/upload";

/** A message as its sender laid it out, for a frame in its conversation. With `?images=1`, images from elsewhere load too. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const images = new URL(request.url).searchParams.get("images") === "1";
  const { id } = await params;
  let html = "";
  const result = await answer(async () => {
    html = await team().mail.original(await currentSession(), id, { images, ownHost: request.headers.get("host") ?? undefined });
    return {};
  });
  if (!result.ok) return result;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": originalCsp(images), "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
}
