import { CRM_LIMITS } from "@platform/team/crm";
import { TeamError, type ImportChoices } from "@platform/team/server";
import { revalidatePath } from "next/cache";
import { currentSession, team } from "@/lib/platform";
import { answer, json, readBody } from "@/lib/upload";

/** Imports contacts from a CSV or vCard file, sent as a form with `file` in it. With `preview`, only says what would happen. `add` and `fill` have the rows of likely duplicates to add anyway, or as `row:contact` to fill in that contact with. */
export async function POST(request: Request) {
  const session = await currentSession();
  if (!session) return json({ error: "Sign in to continue." }, 401);
  // With some room for the form around the file.
  const body = await readBody(request, CRM_LIMITS.import + 200_000);
  if (!body) return json({ error: `That file is too big. It can be up to ${CRM_LIMITS.import / 1_000_000} MB.` }, 413);
  return answer(async () => {
    const form = await new Response(body as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData().catch(() => null);
    const file = form?.get("file");
    if (!form || !(file instanceof Blob)) throw new TeamError("invalid", "Choose a file to import.");
    const choices: ImportChoices = {};
    for (const row of String(form.get("add") ?? "").split(",")) if (/^\d{1,9}$/.test(row)) choices[Number(row)] = "add";
    for (const one of String(form.get("fill") ?? "").split(",")) {
      const [, row, fill] = /^(\d{1,9}):(\w{1,64})$/.exec(one) ?? [];
      if (row && fill) choices[Number(row)] = { fill };
    }
    const preview = form.has("preview");
    const report = await team().contacts.importFile(session, { bytes: new Uint8Array(await file.arrayBuffer()), preview, choices });
    if (!preview) revalidatePath("/contacts", "layout");
    return report;
  });
}
