import { redirect } from "next/navigation";

/** A form's responses live in the Docket inbox, filtered to that form. */
export default async function FormResponses({ params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  redirect(`/docket/responses?form=${encodeURIComponent(formId)}`);
}
