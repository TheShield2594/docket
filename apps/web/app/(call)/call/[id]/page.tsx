import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { Call } from "./call";

export const metadata: Metadata = { title: "Call" };

export default async function CallPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  const { id } = await params;
  if (!team().calls.offered) notFound();
  const { place, people } = await orNotFound(team().calls.get(session, id));
  return <Call id={id} title={place.title} back={place.href} people={people} />;
}
