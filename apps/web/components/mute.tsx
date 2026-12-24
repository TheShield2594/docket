import type { Session } from "@platform/auth";
import type { Pointer } from "@platform/team/server";
import { setMuted } from "@/app/(platform)/inbox/actions";
import { team } from "@/lib/platform";
import { ActionButton } from "./forms";

/** Stops hearing about something outside the app. Only there for people who do hear about things. */
export async function Mute({ session, about, className = "quiet" }: { session: Session; about: Pointer; className?: string }) {
  const muted = await team().notices.muted(session, about);
  if (muted === null) return null;
  return (
    <ActionButton action={setMuted.bind(null, about, !muted)} className={className} title={muted ? "Hear about this outside the app again" : "Hear nothing about this outside the app. It still shows in your inbox."}>
      {muted ? "Muted. Unmute" : "Mute"}
    </ActionButton>
  );
}
