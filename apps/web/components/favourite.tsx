import type { Session } from "@platform/auth";
import type { Pointer } from "@platform/team/server";
import { setFavourite } from "@/app/(platform)/inbox/actions";
import { team } from "@/lib/platform";
import { ActionButton } from "./forms";

/** Keeps something at hand in the sidebar, for this person only. */
export async function Favourite({ session, about }: { session: Session; about: Pointer }) {
  const on = await team().favourites.has(session, about);
  return (
    <ActionButton action={setFavourite.bind(null, about, !on)} className="quiet" aria-pressed={on} title={on ? "Take it out of your sidebar" : "Keep it in your sidebar. Only you see that."}>
      <span aria-hidden="true">{on ? "★" : "☆"}</span> Favourite
    </ActionButton>
  );
}
