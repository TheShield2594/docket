import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { answersFromLink } from "@platform/docket/engine";
import { findPublishedForm } from "@platform/docket/server";
import { db } from "@/lib/platform";
import { RespondentPage } from "../../f/[slug]/respondent-page";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const form = await findPublishedForm(db(), (await params).slug);
  return { title: form?.definition.title ?? "Form not found" };
}

/**
 * The form as other websites show it, in a frame. It has an address of its own because the
 * headers that let a page be framed go by address, and `/f/…` must never be framed.
 */
export default async function EmbeddedForm({ params, searchParams }: Props) {
  const { slug } = await params;
  const form = await findPublishedForm(db(), slug);
  if (!form) notFound();
  // Versions published before there was a setting don't have it, and never agreed to this.
  if (!form.definition.settings.embed?.enabled) {
    return (
      <RespondentPage slug={slug} form={form} embedded>
        <p>
          This form can&apos;t be filled in here.{" "}
          <a href={`/f/${slug}`} target="_blank" rel="noreferrer">
            Open it on its own page
          </a>
          .
        </p>
      </RespondentPage>
    );
  }
  return <RespondentPage slug={slug} form={form} embedded start={{ initialAnswers: answersFromLink(form.definition, await searchParams) }} />;
}
