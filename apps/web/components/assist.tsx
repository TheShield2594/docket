import type { Session } from "@platform/auth";
import { team } from "@/lib/platform";
import { AssistMenu } from "./assist-menu";

/** What the assistant can do with what's open. Nothing if it's off, or kept from this. */
export async function Assist({ session, about, push = false }: { session: Session; about: { kind: "note" | "thread" | "channel" | "message" | "task"; id: string }; push?: boolean }) {
  const actions = await team().assistant.offers(session, about);
  return actions && <AssistMenu about={about} actions={actions} push={push} />;
}
