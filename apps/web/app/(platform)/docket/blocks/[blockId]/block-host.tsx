"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Section } from "@platform/docket/schema";
import { asForm, Builder } from "@platform/docket/ui/builder";
import { saveBlock } from "../actions";

/** The form builder with only the block's section in it. */
export function BlockHost({ id, name, section, updatedAt }: { id: string; name: string; section: Section; updatedAt: string }) {
  const router = useRouter();
  const [initial] = useState(() => asForm(section, name));
  return <Builder oneSection initial={initial} draftUpdatedAt={updatedAt} publishedIds={[]} onSave={(d, at) => saveBlock(id, d, at)} onSaved={() => router.refresh()} />;
}
