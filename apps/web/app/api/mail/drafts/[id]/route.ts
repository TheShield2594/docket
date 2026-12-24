import { currentSession, team } from "@/lib/platform";
import { answer, json, readBody } from "@/lib/upload";

type Context = { params: Promise<{ id: string }> };
const MAX = 1_500_000;

/** Keeps what someone has written so far. An address rather than an action, so it still arrives when the page is closing. */
export async function PUT(request: Request, { params }: Context) {
  const session = await currentSession();
  if (!session) return json({ error: "You're signed out, so this draft isn't being saved. Sign in again in another tab." }, 401);
  const bytes = await readBody(request, MAX);
  if (!bytes) return json({ error: "This message is too long to save." }, 413);
  let body: Record<string, unknown>;
  try {
    body = Object(JSON.parse(new TextDecoder().decode(bytes))) as Record<string, unknown>;
  } catch {
    return json({ error: "That isn't a draft." }, 400);
  }
  const text = (key: string) => (typeof body[key] === "string" ? body[key] : "");
  const { id } = await params;
  return answer(async () => {
    await team().mail.saveDraft(
      session,
      { id, rev: text("rev"), seen: text("seen") || undefined },
      { mailboxId: text("mailboxId"), threadId: text("threadId") || undefined, to: text("to"), cc: text("cc"), bcc: text("bcc"), subject: text("subject"), text: text("text"), attachments: Array.isArray(body.attachments) ? body.attachments.map(String) : [] },
      body.leaving === true,
    );
    return {};
  });
}

/** Throws a draft away, unless another window has saved it since. */
export async function DELETE(request: Request, { params }: Context) {
  const { id } = await params;
  const q = new URL(request.url).searchParams;
  return answer(async () => {
    await team().mail.discardDraft(await currentSession(), { id, rev: q.get("rev") ?? "", seen: q.get("seen") ?? undefined });
    return {};
  });
}
