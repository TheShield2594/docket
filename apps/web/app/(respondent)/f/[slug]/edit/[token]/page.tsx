import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findPublishedForm } from "@platform/docket/server";
import { db, responses } from "@/lib/platform";
import { EDIT_REFUSED } from "../../edit-refused";
import { RespondentPage } from "../../respondent-page";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string; token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const form = await findPublishedForm(db(), (await params).slug);
  return { title: form?.definition.title ?? "Form not found", robots: { index: false, follow: false } };
}

/** A link to change what was sent: the answers, on the version of the form they were sent on. */
export default async function EditForm({ params }: Props) {
  const { slug, token } = await params;
  const latest = await findPublishedForm(db(), slug);
  if (!latest) notFound();
  const found = await responses().editable(latest, token);

  if (!found.ok) {
    return (
      <RespondentPage slug={slug} form={latest}>
        <div className="dk-content" role="status">
          <h2 className="dk-content__title">Your answers can&apos;t be changed</h2>
          <p>{EDIT_REFUSED[found.reason]}</p>
          {found.reference && (
            <p>
              Your reference is <strong>{found.reference}</strong>.
            </p>
          )}
        </div>
      </RespondentPage>
    );
  }
  return (
    <RespondentPage
      slug={slug}
      form={found.form}
      edit={{ token, revision: found.revision }}
      notice={
        <p className="dk-resumed">
          These are the answers you sent, reference {found.reference}. Nothing changes until you choose Save changes.
        </p>
      }
      start={{ initialAnswers: found.answers, prefill: { fields: found.prefilled } }}
    />
  );
}
