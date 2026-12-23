import { redirect } from "next/navigation";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";

/** The direct conversation with someone. */
export default async function With({ params }: { params: Promise<{ userId: string }> }) {
  const channel = await orNotFound(team().chat.openDm(await requireSession(), [(await params).userId]));
  redirect(`/chat/${channel.id}`);
}
