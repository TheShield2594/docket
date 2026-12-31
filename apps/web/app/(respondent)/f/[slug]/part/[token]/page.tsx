import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findPublishedForm } from "@platform/docket/server";
import { AnswerList } from "@platform/docket/ui/renderer";
import { db, responses } from "@/lib/platform";
import { PART_REFUSED } from "../../edit-refused";
import { RespondentPage } from "../../respondent-page";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string; token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const form = await findPublishedForm(db(), (await params).slug);
  return { title: form?.definition.title ?? "Form not found", robots: { index: false, follow: false } };
}

/** A later person's part of a form that several people fill in, from their own private link. */
export default async function PartOfForm({ params }: Props) {
  const { slug, token } = await params;
  const latest = await findPublishedForm(db(), slug);
  if (!latest) notFound();
  const found = await responses().openPart(latest, token);

  if (!found.ok) {
    return (
      <RespondentPage slug={slug} form={latest}>
        <div className="dk-content" role="status">
          <h2 className="dk-content__title">{found.reason === "sent" ? "All done" : "This part can\u2019t be filled in"}</h2>
          <p>{PART_REFUSED[found.reason]}</p>
          {found.reference && (
            <p>
              The reference is <strong>{found.reference}</strong>.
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
      later={{ token, part: found.part }}
      notice={
        <>
          <p className="dk-resumed">
            {found.started ? "Welcome back. What you saved is filled in below." : "Someone else has filled in the first part of this form."} This part is for: <strong>{found.person.label}</strong>. The reference is {found.reference}.
          </p>
          {found.earlier && (
            <details className="dk-earlier">
              <summary>Read the earlier answers</summary>
              <AnswerList {...found.earlier} />
            </details>
          )}
        </>
      }
      start={{ initialAnswers: found.answers, initialPageId: found.lastPageId, initialFieldId: found.lastFieldId }}
    />
  );
}
