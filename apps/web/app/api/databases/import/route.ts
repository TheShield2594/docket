import { TABLE_LIMITS } from "@platform/team/table";
import { revalidatePath } from "next/cache";
import { currentSession, team } from "@/lib/platform";
import { answer, json, readBody } from "@/lib/upload";

/** Imports a CSV file, sent as the body: into the database `id`, or a new one called `name`. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return json({ error: "Sign in to continue." }, 401);
  const q = new URL(request.url).searchParams;
  const bytes = await readBody(request, TABLE_LIMITS.csv);
  if (!bytes) return json({ error: `That file is too big. CSV files can be up to ${TABLE_LIMITS.csv / 1_000_000} MB.` }, 413);
  return answer(async () => {
    const made = await team().databases.importCsv(session, { id: q.get("id") ?? undefined, name: q.get("name") ?? undefined, isPrivate: q.has("private"), bytes });
    revalidatePath("/databases", "layout");
    return made;
  });
}
