import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findPublishedForm } from "@platform/docket/server";
import { db, responses } from "@/lib/platform";
import { RespondentPage } from "../../respondent-page";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string; token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const form = await findPublishedForm(db(), (await params).slug);
  return { title: form?.definition.title ?? "Form not found", robots: { index: false, follow: false } };
}

/** A "save and finish later" link: the saved answers, reopened on the page they were left on. */
export default async function ResumeForm({ params }: Props) {
  const { slug, token } = await params;
  const form = await findPublishedForm(db(), slug);
  if (!form) notFound();
  const saved = form.closed ? null : await responses().resume(form, token);

  if (!saved && !form.closed) {
    return (
      <RespondentPage slug={slug} form={form}>
        <div className="dk-content" role="status">
          <h2 className="dk-content__title">This link no longer works</h2>
          <p>It may have expired, or the answers saved with it have already been sent. Saved answers are kept for {form.definition.settings.saveAndResume.expiresDays} days.</p>
          <p>
            <a href={`/f/${slug}`}>Start the form again</a>
          </p>
        </div>
      </RespondentPage>
    );
  }

  const until = saved ? new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: form.definition.settings.timezone ?? "UTC" }).format(saved.expiresAt) : "";
  return (
    <RespondentPage
      slug={slug}
      form={form}
      notice={<p className="dk-resumed">Welcome back. Your saved answers are filled in below. This link works until {until}.</p>}
      start={saved ? { initialAnswers: saved.answers, prefill: { fields: saved.prefilled }, initialPageId: saved.lastPageId, initialFieldId: saved.lastFieldId, resumeToken: token } : undefined}
    />
  );
}
