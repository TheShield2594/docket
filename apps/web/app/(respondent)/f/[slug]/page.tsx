import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { findPublishedForm, HONEYPOT_NAME, preparePublished, spam } from "@platform/docket/server";
import { FormRenderer, themeStyle, todayIn } from "@platform/docket/ui/renderer";
import { db, spamGuard } from "@/lib/platform";
import { submitResponse } from "./actions";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

const load = (slug: string) => findPublishedForm(db(), slug);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const form = await load((await params).slug);
  return { title: form?.definition.title ?? "Form not found" };
}

export default async function RespondentForm({ params }: Props) {
  const { slug } = await params;
  const form = await load(slug);
  if (!form) notFound();
  const { definition } = form;
  const prepared = preparePublished(form.id, form.version, definition);
  const captcha = definition.settings.spam.captcha === "altcha";

  return (
    <div className="dk-root" style={themeStyle(definition.theme) as CSSProperties}>
      <a className="dk-skip" href="#form">
        Skip to the form
      </a>
      <header className="dk-header">
        <span>{definition.title}</span>
      </header>
      <main className="dk-main" id="form">
        <h1>{definition.title}</h1>
        {definition.description ? <p className="dk-intro">{definition.description}</p> : null}
        {form.closed ? (
          <p>This form is no longer taking responses.</p>
        ) : (
          <FormRenderer
            definition={definition}
            order={prepared.order}
            today={todayIn(definition.settings.timezone)}
            stamp={spam.issueStamp(spamGuard.secret(), form.id)}
            honeypotName={HONEYPOT_NAME}
            uploadUrl={`/api/f/${slug}/files`}
            challengeUrl={captcha ? `/api/f/${slug}/challenge` : undefined}
            onSubmit={submitResponse.bind(null, slug)}
          />
        )}
      </main>
      <footer className="dk-footer">
        <span>Your answers are stored by the organisation that runs this form, and nowhere else.</span>
        {definition.settings.branding.showFooter ? <span>Made with Docket</span> : null}
      </footer>
    </div>
  );
}
