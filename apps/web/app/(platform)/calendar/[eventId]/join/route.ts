import { redirect } from "next/navigation";
import { JOINING } from "@platform/team/day";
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
  // A repeating one gives its next time. If that's further off than this person is reminded, the reminder was of one that's gone by, and shouldn't lead to the next.
  const minutes = (found.event.startsAt.getTime() - Date.now()) / 60_000;
  const reminded = found.reminder ? [found.reminder.minutes, ...(found.reminder.more ?? [])] : [(await team().events.settings(session)).remind];
  const early = found.series !== null && minutes > Math.max(JOINING, ...reminded.map((m) => m ?? 0));
  const over = early || found.event.endsAt.getTime() < Date.now();
  redirect(!over && found.meeting ? found.meeting : !over && team().calls.offered ? `/call/${found.event.id}` : `/calendar/${eventId}`);
}
