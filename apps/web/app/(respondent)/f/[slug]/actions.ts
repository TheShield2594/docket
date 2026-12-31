"use server";

import { randomBytes } from "node:crypto";
import { newId } from "@platform/core";
import { isAddress } from "@platform/mail";
import { EDIT_DAYS, findPublishedForm, responseReference, spam, type EditLink } from "@platform/docket/server";
import { todayIn, type EmailLinkRequest, type EmailLinkResult, type RendererSubmission, type SaveRequest, type SaveResult, type SubmitResult } from "@platform/docket/ui/renderer";
import { db, docketMail, responses, spamGuard, visitorIp } from "@/lib/platform";
import { EDIT_REFUSED } from "./edit-refused";

const UNAVAILABLE = "This form isn't taking responses any more.";
const STALE_LINK = "The link you opened has been replaced, so your answers can't be sent with it. Ask whoever sent it for a new one.";
/** In an hour, by one visitor on one form. */
const EDITS_PER_VISITOR = 30;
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

  const screened = await spam.screenSubmission({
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
    return { ok: true, title, message, reference: responseReference(newId("rsp")), edit: definition.settings.respondentEdit?.enabled ? editLink(slug, fakeEditLink()) : undefined };
  }

  const out = await responses().submit(form, { answers: submission?.answers ?? {}, resumeToken: submission?.resumeToken, signed: submission?.signed, prefilled: submission?.prefilled, today });
  if (!out.ok) {
    if (out.reason === "too_large") return { ok: false, message: TOO_LARGE };
    if (out.reason === "stale_link") return { ok: false, message: STALE_LINK };
    return { ok: false, message: "Some answers need another look.", errors: out.errors };
  }
  return {
    ok: true,
    title: out.state.render(definition.settings.confirmation.title),
    message: out.state.render(definition.settings.confirmation.message),
    reference: out.reference,
    emailed: out.emailed,
    edit: out.edit ? editLink(slug, out.edit) : undefined,
  };
}

const editLink = (slug: string, { token, expiresAt }: EditLink) => ({ path: `/f/${slug}/edit/${token}`, expiresAt: expiresAt.toISOString() });
/** One that opens nothing, for a bot that's told its response was saved. */
const fakeEditLink = (): EditLink => ({ token: randomBytes(32).toString("base64url"), expiresAt: new Date(Date.now() + EDIT_DAYS * 86_400_000) });

/** Changes answers that were sent before. The link is what lets them, so there are no spam checks but a limit. */
export async function saveEdit(slug: string, token: string, revision: number, submission: RendererSubmission): Promise<SubmitResult> {
  const form = await findPublishedForm(db(), slug);
  if (!form) return { ok: false, message: UNAVAILABLE };
  if (!(await spamGuard.edits.hit(spam.visitorKey(spamGuard.secret(), `edit ${form.id}`, await visitorIp()), EDITS_PER_VISITOR)).allowed) return { ok: false, message: "That's a lot of changes in a short time. Try again in an hour." };
  const { timezone } = form.definition.settings;
  const out = await responses().saveEdit(form, String(token), { answers: submission?.answers ?? {}, revision: Number(revision), today: todayIn(timezone) });
  if (out.ok) {
    return { ok: true, title: out.changed ? "Your changes are saved" : "Nothing has changed", message: out.changed ? "They replace the answers you sent before. To change something again, open the same link." : "Your answers are the same as before.", reference: out.reference };
  }
  if (out.reason === "invalid") return { ok: false, message: "Some answers need another look.", errors: out.errors };
  if (out.reason === "too_large") return { ok: false, message: TOO_LARGE };
  if (out.reason === "stale") return { ok: false, message: "These answers have been changed somewhere else since you opened this page. Reload it to see them, then make your change again." };
  return { ok: false, message: EDIT_REFUSED[out.reason] };
}

/** "Save and finish later": stores the unfinished answers and returns a private link. */
export async function saveProgress(slug: string, request: SaveRequest): Promise<SaveResult> {
  const form = await findPublishedForm(db(), slug);
  if (!form || form.closed) return { ok: false, message: UNAVAILABLE };

  // The same checks as submitting, except the proof of work, which is for the final send.
  const screened = await spam.screenSubmission({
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
    lastFieldId: request?.lastFieldId,
    token: request?.token,
    signed: request?.signed,
    prefilled: request?.prefilled,
    today: todayIn(form.definition.settings.timezone),
  });
  if (!out.ok) return { ok: false, message: out.reason === "too_large" ? TOO_LARGE : out.reason === "stale_link" ? STALE_LINK : "This form doesn't offer saving and finishing later." };
  return { ok: true, token: out.token, path: `/f/${slug}/resume/${out.token}`, expiresAt: out.expiresAt.toISOString() };
}

/** Resume links emailed in an hour, for one visitor on one form, and to one address from anywhere. */
const LINKS_PER_VISITOR = 5;
const LINKS_PER_ADDRESS = 3;

/** Emails a link that was just made for this visitor. The address isn't stored or logged. */
export async function emailResumeLink(slug: string, request: EmailLinkRequest): Promise<EmailLinkResult> {
  const mail = docketMail();
  const form = await findPublishedForm(db(), slug);
  if (!mail || !form || form.closed) return { ok: false, message: "Links can't be emailed from this form. Copy the link instead." };
  const to = typeof request?.email === "string" ? request.email.trim() : "";
  if (!isAddress(to)) return { ok: false, message: "Enter an email address like name@example.com." };

  const secret = spamGuard.secret();
  if (spam.honeypotTripped(request.honeypot) || !spam.checkStamp(secret, form.id, request.stamp).ok) return { ok: false, message: "The link couldn't be sent. Copy it instead, or reload the page and try again." };
  // Only for answers really saved here, so this can't be used to send people anything else.
  const saved = await responses().resume(form, String(request.token ?? ""));
  if (!saved) return { ok: false, message: "That link no longer works. Save your answers again first." };
  const visitor = await spamGuard.links.hit(spam.visitorKey(secret, `link ${form.id}`, await visitorIp()), LINKS_PER_VISITOR);
  if (!visitor.allowed || !(await spamGuard.links.hit(spam.visitorKey(secret, "link address", to.toLowerCase()), LINKS_PER_ADDRESS)).allowed) return { ok: false, message: "That's a lot of emails in a short time. Copy the link instead, or try again in an hour." };

  const sent = await mail.sendResumeLink(form, slug, { token: request.token, expiresAt: saved.expiresAt, to });
  return sent ? { ok: true } : { ok: false, message: "The link couldn't be emailed just now. Copy it instead, or try again." };
}
