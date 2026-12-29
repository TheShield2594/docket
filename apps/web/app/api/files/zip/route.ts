import { Readable } from "node:stream";
import { AccessDenied } from "@platform/auth";
import { TeamError, zip, type FileTarget } from "@platform/team/server";
import { currentSession, team } from "@/lib/platform";

/** Several files and folders in one download, as `item=file:<id>` and `item=folder:<id>`. What can't be had is listed in it. */
export async function GET(request: Request) {
  const items = new URL(request.url).searchParams.getAll("item").flatMap((v): FileTarget[] => {
    const [kind, id] = v.split(":");
    return (kind === "file" || kind === "folder") && id ? [{ kind, id }] : [];
  });
  try {
    const { entries, failed } = await team().files.gather(await currentSession(), items);
    if (!entries.length) return new Response("There are no files in what you chose, or you can't see them.", { status: 404 });
    const missing: string[] = failed.map((f) => f.error);
    async function* all() {
      for (const e of entries)
        yield {
          ...e,
          open: async () => {
            const body = await e.open();
            if (!body) missing.push(`${e.path}: missing from storage.`);
            return body;
          },
        };
      let path = "Not included.txt";
      for (let n = 2; entries.some((e) => e.path.toLowerCase() === path.toLowerCase()); n++) path = `Not included (${n}).txt`;
      if (missing.length) yield { path, at: new Date(), open: async () => new TextEncoder().encode(`${missing.join("\r\n")}\r\n`) };
    }
    return new Response(Readable.toWeb(Readable.from(zip(all()))) as ReadableStream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="Files.zip"',
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    if (e instanceof AccessDenied) return new Response(e.message, { status: 403 });
    if (e instanceof TeamError) return new Response(e.message, { status: e.code === "not_found" ? 404 : 400 });
    throw e;
  }
}
