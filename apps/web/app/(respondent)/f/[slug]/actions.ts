"use server";

import { processSubmission } from "@platform/docket/engine";
import { findPublishedForm, preparePublished, spam } from "@platform/docket/server";
import { todayIn, type RendererSubmission, type SubmitResult } from "@platform/docket/ui/renderer";
import { db, spamGuard, visitorIp } from "@/lib/platform";

/**
 * The server's check of a submission: spam screening, then the same engine the
 * browser ran (the server's answer is the one that counts).
 * Saving the response is build step 7.
 */
export async function submitResponse(slug: string, submission: RendererSubmission): Promise<SubmitResult> {
  const form = await findPublishedForm(db(), slug);
  if (!form || form.closed) return { ok: false, message: "This form isn't taking responses any more." };
  const { definition } = form;

  const screened = spam.screenSubmission({
    secret: spamGuard.secret(),
    formId: form.id,
    settings: definition.settings.spam,
    ip: await visitorIp(),
    stamp: submission?.stamp,
    honeypot: submission?.honeypot,
    proof: submission?.proof,
    limiter: spamGuard.submissions,
    guard: spamGuard.replay,
  });
  if (!screened.ok && !screened.spam) return { ok: false, message: screened.message };

  const prepared = preparePublished(form.id, form.version, definition);
  const result = processSubmission(prepared, submission?.answers ?? {}, { today: todayIn(definition.settings.timezone) });
  const confirmation = {
    ok: true as const,
    title: result.state.render(definition.settings.confirmation.title),
    message: result.state.render(definition.settings.confirmation.message),
  };
  // Looks automated: answer as if it worked, keep nothing.
  if (!screened.ok) return confirmation;
  if (!result.ok) return { ok: false, message: "Some answers need another look.", errors: result.errors };

  return { ok: false, message: "Your answers passed every check. Saving responses arrives in the next build step, so nothing was saved yet." };
}
