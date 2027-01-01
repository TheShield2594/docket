import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireSession } from "@/lib/guard";
import { ChatFrame } from "../frame";
import { ForwardForm } from "./form";

export const metadata: Metadata = { title: "Forward a message" };

/** The same as the dialog in a conversation, for whoever opens it in a tab of its own. */
export default async function Forward({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession();
  const { m: id } = await searchParams;
  const form = typeof id === "string" ? await ForwardForm({ session, id }) : null;
  if (!form) notFound();
  return (
    <ChatFrame session={session} current="/chat/forward" title="Forward a message">
      {form}
    </ChatFrame>
  );
}
