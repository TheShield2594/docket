"use server";

import type { CallJoin, CallView } from "@platform/team/server";
import { messageOf, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";

export async function joinCall(id: string, lobby: boolean): Promise<{ error: string } | CallJoin> {
  const session = await requireSession();
  try {
    return await team().calls.join(session, id, { lobby });
  } catch (e) {
    return { error: messageOf(e) };
  }
}

/** How the call is run, asked again every few seconds. Null once it's over, or out of sight. */
export async function viewCall(id: string): Promise<CallView | null> {
  const session = await requireSession();
  try {
    return await team().calls.view(session, id);
  } catch (e) {
    messageOf(e);
    return null;
  }
}

export type CallAct = { do: "admit" | "refuse" | "mute" | "remove" | "hand" | "invite"; who: string } | { do: "rules"; lobby?: boolean; locked?: boolean };
/** What someone in a call does about it or the others. Whether they may is up to the service. */
export async function actInCall(id: string, act: CallAct): Promise<{ error?: string }> {
  const session = await requireSession();
  const { calls } = team();
  try {
    if (act.do === "rules") await calls.setRules(session, id, { ...(typeof act.lobby === "boolean" ? { lobby: act.lobby } : {}), ...(typeof act.locked === "boolean" ? { locked: act.locked } : {}) });
    else if (act.do === "admit" || act.do === "refuse") await calls.admit(session, id, String(act.who), act.do === "admit");
    else if (act.do === "mute") await calls.mute(session, id, String(act.who));
    else if (act.do === "remove") await calls.remove(session, id, String(act.who));
    else if (act.do === "hand") await calls.handTo(session, id, String(act.who));
    else await calls.invite(session, id, [String(act.who)]);
    return {};
  } catch (e) {
    return { error: messageOf(e) };
  }
}
