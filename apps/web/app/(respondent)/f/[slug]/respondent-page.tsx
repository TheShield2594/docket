import type { CSSProperties, ReactNode } from "react";
import { preload } from "react-dom";
import { headers } from "next/headers";
import { partFor, peopleOf, type Part } from "@platform/docket/engine";
import { asksNotToBeCounted, HONEYPOT_NAME, preparePublished, spam, type PublishedForm } from "@platform/docket/server";
import { FONTS_CSS, formFont } from "@platform/docket/schema";
import { FormHeader, FormRenderer, themeStyle, todayIn, type FormRendererProps } from "@platform/docket/ui/renderer";
import { docketMail, spamGuard } from "@/lib/platform";
import { emailNextPart, emailResumeLink, saveEdit, savePart, saveProgress, submitPart, submitResponse } from "./actions";

/** The respondent's page around the form: header, title, the form (or a message), footer. */
export async function RespondentPage({
  slug,
  form,
  notice,
  start,
  edit,
  later,
  embedded = false,
  children,
}: {
  slug: string;
  form: PublishedForm;
  /** Shown above the form, e.g. "Welcome back". */
  notice?: ReactNode;
  /** Answers to begin with: from the link, or with their page and token, a resumed attempt's. */
  start?: Pick<FormRendererProps, "initialAnswers" | "prefill" | "initialPageId" | "initialFieldId" | "resumeToken">;
  /** They're changing a response they sent. */
  edit?: { token: string; revision: number } | undefined;
  /** They're not the first of several people, and this is their part. */
  later?: { token: string; part: Part } | undefined;
  /** Inside another site's page, which has a header of its own. */
  embedded?: boolean;
  /** Shown instead of the form. */
  children?: ReactNode;
}) {
  const { definition } = form;
  const prepared = preparePublished(form.id, form.version, definition);
  const [first] = peopleOf(definition);
  // Nobody is sent questions that are for someone else.
  const part = later?.part ?? (first && !edit ? partFor(prepared, first, {}) : null);
  const captcha = !edit && !later && definition.settings.spam.captcha === "altcha";

  let body: ReactNode = children;
  if (!body && form.closed) body = <p>This form is no longer taking responses.</p>;
  body ??= (
    <FormRenderer
      definition={part?.definition ?? definition}
      order={part?.order ?? prepared.order}
      fills={part?.fills}
      today={todayIn(definition.settings.timezone)}
      stamp={spam.issueStamp(spamGuard.secret(), form.id)}
      honeypotName={HONEYPOT_NAME}
      uploadUrl={`/api/f/${slug}/files${edit || later ? `?version=${form.version}` : ""}`}
      stats={edit || later || definition.settings.analytics?.enabled === false || asksNotToBeCounted(await headers()) ? undefined : { url: `/api/f/${slug}/events`, version: form.version }}
      challengeUrl={captcha ? `/api/f/${slug}/challenge` : undefined}
      editing={!!edit}
      onSubmit={edit ? saveEdit.bind(null, slug, edit.token, edit.revision) : later ? submitPart.bind(null, slug, later.token) : submitResponse.bind(null, slug)}
      onSave={!edit && definition.settings.saveAndResume.enabled ? (later ? savePart.bind(null, slug, later.token) : saveProgress.bind(null, slug)) : undefined}
      onEmailLink={docketMail() && !later ? emailResumeLink.bind(null, slug) : undefined}
      onEmailNext={docketMail() && part ? emailNextPart.bind(null, slug) : undefined}
      notice={notice}
      {...start}
    />
  );

  const font = formFont(definition.theme.font);
  if (font) preload(font.file, { as: "font", type: "font/woff2", crossOrigin: "anonymous" });

  return (
    <div className="dk-root" style={themeStyle(definition.theme) as CSSProperties}>
      {font && <link rel="stylesheet" href={FONTS_CSS} precedence="default" />}
      <a className="dk-skip" href="#form">
        Skip to the form
      </a>
      {!embedded && (
<FormHeader definition={definition} logoUrl={(id) => `/f/${slug}/logo/${id}`} />
      )}
      <main className="dk-main" id="form">
        <h1>{definition.title}</h1>
        {definition.description ? <p className="dk-intro">{definition.description}</p> : null}
        {body}
      </main>
      <footer className="dk-footer">
        <span>Your answers are stored by the organisation that runs this form, and nowhere else.</span>
        {definition.settings.branding.showFooter ? <span>Made with Docket</span> : null}
      </footer>
    </div>
  );
}
