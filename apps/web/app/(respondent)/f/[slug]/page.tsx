import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findPublishedForm } from "@/lib/forms";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

const SLUG = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

async function load(slug: string) {
  return SLUG.test(slug) ? findPublishedForm(slug) : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const form = await load((await params).slug);
  return { title: form?.definition.title ?? "Form not found" };
}

export default async function RespondentForm({ params }: Props) {
  const form = await load((await params).slug);
  if (!form) notFound();
  const { definition } = form;

  return (
    <>
      <header className="dk-header">
        <span>{definition.title}</span>
      </header>
      <main className="dk-main" id="form">
        <h1>{definition.title}</h1>
        {definition.description ? <p>{definition.description}</p> : null}
        {form.closed ? (
          <p>This form is no longer taking responses.</p>
        ) : (
          // The renderer (scrolling and multi-page layouts) replaces this in build step 6.
          <p className="dk-muted">
            {definition.pages.length} {definition.pages.length === 1 ? "page" : "pages"} · the form renderer comes in the next build steps.
          </p>
        )}
      </main>
    </>
  );
}
