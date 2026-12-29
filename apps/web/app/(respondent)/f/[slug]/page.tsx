import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { answersFromLink } from "@platform/docket/engine";
import { findPublishedForm } from "@platform/docket/server";
import { db } from "@/lib/platform";
import { RespondentPage } from "./respondent-page";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const load = (slug: string) => findPublishedForm(db(), slug);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const form = await load((await params).slug);
  return { title: form?.definition.title ?? "Form not found" };
}

export default async function RespondentForm({ params, searchParams }: Props) {
  const { slug } = await params;
  const form = await load(slug);
  if (!form) notFound();
  return <RespondentPage slug={slug} form={form} start={{ initialAnswers: answersFromLink(form.definition, await searchParams) }} />;
}
