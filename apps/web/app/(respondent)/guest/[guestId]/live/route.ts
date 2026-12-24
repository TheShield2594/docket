import { TeamError } from "@platform/team/server";
import { eventStream } from "@/lib/event-stream";
import { live, team } from "@/lib/platform";
import { guestSecret } from "../../shared";

export const dynamic = "force-dynamic";

/** Says that a guest's channel changed, and nothing about how. Ends when their access does. */
export async function GET(request: Request, { params }: { params: Promise<{ guestId: string }> }) {
  const { guestId } = await params;
  const secret = await guestSecret();
  const still = () => team().guests.where(guestId, secret);
  try {
    const { workspaceId, channelId } = await still();
    return eventStream(
      request,
      (send, stop) => live().watchChannel(workspaceId, channelId, () => void still().then(() => send("data: changed\n\n"), stop)),
      async () => void (await still()),
    );
  } catch (e) {
    if (e instanceof TeamError) return new Response(e.message, { status: 401 });
    throw e;
  }
}
