import { Readable } from "node:stream";
import { logos } from "@/lib/platform";

/** A form's logo, for anyone. What an address shows never changes, so browsers can keep it. */
export async function GET(_: Request, { params }: { params: Promise<{ slug: string; fileId: string }> }) {
  const { slug, fileId } = await params;
  const found = await logos().forForm(slug, fileId);
  if (!found) return new Response("There's no logo here.", { status: 404 });
  return new Response(Readable.toWeb(found.body) as ReadableStream, { headers: { "Content-Type": found.mimeType, "Cache-Control": "public, max-age=31536000, immutable" } });
}
