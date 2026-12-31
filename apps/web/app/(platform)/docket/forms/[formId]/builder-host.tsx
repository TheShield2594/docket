"use client";

import { useRouter } from "next/navigation";
import type { FormDefinition } from "@platform/docket/schema";
import { Builder, type SavedBlock } from "@platform/docket/ui/builder";
import { sendFile } from "@/lib/send-file";
import { keepBlock } from "../../blocks/actions";
import { saveDraftDefinition } from "../../actions";

const LOGOS = {
  add: (file: File) => sendFile<{ fileId: string; width: number; height: number }>("/api/docket/logo", file),
  url: (id: string) => `/api/docket/logo/${id}`,
};

/** The builder, saving through the server action and refreshing the publish panel after each save. */
export function BuilderHost({ formId, initial, draftUpdatedAt, publishedIds, canEmail, blocks }: { blocks: SavedBlock[]; formId: string; initial: FormDefinition; draftUpdatedAt: string; publishedIds: string[]; canEmail: boolean }) {
  const router = useRouter();
  return (
    <Builder
      initial={initial}
      draftUpdatedAt={draftUpdatedAt}
      publishedIds={publishedIds}
      canEmail={canEmail}
      logos={LOGOS}
      blocks={{ list: blocks, save: async (b) => { const out = await keepBlock(b); if (out.ok) router.refresh(); return out; } }}
      onSave={(definition, at) => saveDraftDefinition(formId, definition, at)}
      onSaved={() => router.refresh()}
    />
  );
}
