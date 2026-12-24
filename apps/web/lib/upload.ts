import "server-only";
import { AccessDenied } from "@platform/auth";
import { TeamError } from "@platform/team/server";

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** A request's body, or null as soon as it passes `max` bytes, whatever its headers claim. */
export async function readBody(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? "0") > max) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  if (request.body)
    for await (const part of request.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.byteLength;
      if (size > max) return null;
      parts.push(part);
    }
  return Buffer.concat(parts);
}

/** Runs an upload, turning expected problems into an answer the page can show. */
export async function answer(run: () => Promise<unknown>): Promise<Response> {
  try {
    return json(await run());
  } catch (e) {
    if (e instanceof AccessDenied) return json({ error: e.message }, 403);
    if (e instanceof TeamError) return json({ error: e.message }, e.code === "not_found" ? 404 : e.code === "conflict" ? 409 : 400);
    throw e;
  }
}
