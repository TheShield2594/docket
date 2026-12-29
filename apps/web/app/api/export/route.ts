import { Readable } from "node:stream";
import { InboxError } from "@platform/docket/server";
import { cleanFileName } from "@platform/storage";
import { zip, type ZipEntry } from "@platform/team/server";
import { auth, currentSession, formsService, inbox, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

/** All that the signed-in person can see, in one download. What couldn't be put in is listed in it. */
export async function GET() {
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const tz = await timeZone();
  const missing: string[] = [];
  async function* all(): AsyncGenerator<ZipEntry> {
    yield* team().exportAll(session, { tz }, (why) => missing.push(why));
    // Only editors can take responses away.
    const names = new Set<string>();
    for (const f of canEdit ? await formsService().list(session) : []) {
      const plain = cleanFileName(f.title.trim() || "Untitled").slice(0, 120);
      let name = plain;
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${plain} (${n})`;
      names.add(name.toLowerCase());
      const at = new Date();
      try {
        const { body } = await inbox().exportResponses(session, f.id, "csv");
        yield { path: `Form responses/${name}.csv`, at, open: async () => new TextEncoder().encode(body) };
      } catch (e) {
        if (!(e instanceof InboxError)) throw e;
        missing.push(`The responses to ${f.title}: ${e.message}`);
      }
    }
    if (missing.length) yield { path: "Not included.txt", at: new Date(), open: async () => new TextEncoder().encode(`${missing.join("\r\n")}\r\n`) };
  }
  return new Response(Readable.toWeb(Readable.from(zip(all()))) as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="Docket ${new Date().toISOString().slice(0, 10)}.zip"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
