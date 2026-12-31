"use server";

import type { ReactNode } from "react";
import { requireSession } from "@/lib/guard";
import { ForwardForm } from "./form";

/** What the forward dialog shows. */
export async function openForward(id: string): Promise<ReactNode> {
  return (await ForwardForm({ session: await requireSession(), id })) ?? <p className="note">This message is gone, or you can&apos;t see it any more.</p>;
}
