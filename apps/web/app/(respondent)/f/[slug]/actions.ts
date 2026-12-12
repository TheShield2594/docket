"use server";

import { newId } from "@platform/core";
import { findPublishedForm, responseReference, spam } from "@platform/docket/server";
import { todayIn, type RendererSubmission, type SaveRequest, type SaveResult, type SubmitResult } from "@platform/docket/ui/renderer";
import { db, responses, spamGuard, visitorIp } from "@/lib/platform";

const UNAVAILABLE = "This form isn't taking responses any more.";
const TOO_LARGE = "Your answers are too long to send. Shorten the longest ones and try again.";

/**
 * Receives a submission: spam screening, then the response service, which runs
 * the same engine the browser ran (the server's answer is the one that counts)
 * and saves the response.
 */
export async function submitResponse(slug: string, submission: RendererSubmission): Promise<SubmitResult> {
  const form = await findPublishedForm(db(), slug);
  if (!form || form.closed) return { ok: false, message: UNAVAILABLE };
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

  const today = todayIn(definition.settings.timezone);
  if (!screened.ok) {
    // Looks automated: answer as if it worked, keep nothing.
    const { title, message } = definition.settings.confirmation;
    return { ok: true, title, message, reference: responseReference(newId("rsp")) };
  }

  const out = await responses().submit(form, { answers: submission?.answers ?? {}, resumeToken: submission?.resumeToken, today });
  if (!out.ok) {
    if (out.reason === "too_large") return { ok: false, message: TOO_LARGE };
    return { ok: false, message: "Some answers need another look.", errors: out.errors };
  }
  return {
    ok: true,
    title: out.state.render(definition.settings.confirmation.title),
    message: out.state.render(definition.settings.confirmation.message),
    reference: out.reference,
  };
}

/** "Save and finish later": stores the unfinished answers and returns a private link. */
export async function saveProgress(slug: string, request: SaveRequest): Promise<SaveResult> {
  const form = await findPublishedForm(db(), slug);
  if (!form || form.closed) return { ok: false, message: UNAVAILABLE };

  // The same checks as submitting, except the proof of work, which is for the final send.
  const screened = spam.screenSubmission({
    secret: spamGuard.secret(),
    formId: form.id,
    settings: { ...form.definition.settings.spam, captcha: "none" },
    ip: await visitorIp(),
    stamp: request?.stamp,
    honeypot: request?.honeypot,
    proof: null,
    limiter: spamGuard.saves,
    guard: spamGuard.replay,
  });
  if (!screened.ok && !screened.spam) return { ok: false, message: screened.message };
  if (!screened.ok) return { ok: false, message: "Your answers couldn't be saved. Reload the page and try again." };

  const out = await responses().saveProgress(form, {
    answers: request?.answers ?? {},
    lastPageId: request?.lastPageId,
    token: request?.token,
    today: todayIn(form.definition.settings.timezone),
  });
  if (!out.ok) return { ok: false, message: out.reason === "too_large" ? TOO_LARGE : "This form doesn't offer saving and finishing later." };
  return { ok: true, token: out.token, path: `/f/${slug}/resume/${out.token}`, expiresAt: out.expiresAt.toISOString() };
}
