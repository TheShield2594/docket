import { redirect } from "next/navigation";
import { REMINDERS } from "@platform/team/calendar";
import { TeamError } from "@platform/team/server";
import { requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";

/** Takes someone to where an event is held, from a reminder of it. Once it's over, or if it has nowhere to join, to the event. */
export async function GET(_request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const session = await requireSession();
  const { eventId } = await params;
  const found = await team()
    .events.get(session, eventId)
    .catch((e: unknown) => {
      if (e instanceof TeamError) return null;
      throw e;
    });
  if (!found) return new Response("That event doesn't exist, or you can't see it.", { status: 404 });
  // A repeating one gives its next time. A reminder of one that's gone by shouldn't lead there days ahead.
  const early = found.series !== null && found.event.startsAt.getTime() - Date.now() > Math.max(...REMINDERS) * 60_000;
  const over = early || found.event.endsAt.getTime() < Date.now();
  redirect(!over && found.meeting ? found.meeting : !over && team().calls.offered ? `/call/${found.event.id}` : `/calendar/${eventId}`);
}
