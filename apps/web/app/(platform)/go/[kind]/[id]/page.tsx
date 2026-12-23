import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";

/** Where a mention leads, worked out as the person following it. Things they can't see are "not found". */
export default async function Go({ params }: { params: Promise<{ kind: string; id: string }> }) {
  const session = await requireSession();
  const { kind, id } = await params;
  const [ref] = (await team().resolve(session, [{ kind, id }])).values();
  if (!ref) notFound();
  redirect(ref.href);
}
