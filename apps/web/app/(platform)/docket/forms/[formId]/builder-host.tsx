"use client";

import { useRouter } from "next/navigation";
import type { FormDefinition } from "@platform/docket/schema";
import { Builder } from "@platform/docket/ui/builder";
import { saveDraftDefinition } from "../../actions";

/** The builder, saving through the server action and refreshing the publish panel after each save. */
export function BuilderHost({ formId, initial, draftUpdatedAt, publishedIds }: { formId: string; initial: FormDefinition; draftUpdatedAt: string; publishedIds: string[] }) {
  const router = useRouter();
  return (
    <Builder
      initial={initial}
      draftUpdatedAt={draftUpdatedAt}
      publishedIds={publishedIds}
      onSave={(definition, at) => saveDraftDefinition(formId, definition, at)}
      onSaved={() => router.refresh()}
    />
  );
}
