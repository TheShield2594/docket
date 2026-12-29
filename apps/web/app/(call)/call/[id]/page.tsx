import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { Call } from "./call";

export const metadata: Metadata = { title: "Call" };

export default async function CallPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession();
  const { id } = await params;
  if (!team().calls.offered) notFound();
  const [{ place, people }, underWay, { audio }] = await Promise.all([orNotFound(team().calls.get(session, id)), team().calls.underWay(session, id), searchParams]);
  return <Call id={id} title={place.title} back={place.href} people={people} starting={!underWay} audio={audio === "1"} />;
}
