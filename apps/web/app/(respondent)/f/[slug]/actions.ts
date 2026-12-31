"use server";

import { randomBytes } from "node:crypto";
import { newId } from "@platform/core";
import { isAddress } from "@platform/mail";
import { peopleOf } from "@platform/docket/engine";
import { EDIT_DAYS, findPublishedForm, responseReference, spam, type EditLink, type NextPart, type PublishedForm } from "@platform/docket/server";
import { todayIn, type EmailLinkRequest, type EmailLinkResult, type RendererSubmission, type SaveRequest, type SaveResult, type SubmitResult } from "@platform/docket/ui/renderer";
import { db, docketMail, responses, spamGuard, visitorIp } from "@/lib/platform";
import { EDIT_REFUSED, PART_REFUSED } from "./edit-refused";

const UNAVAILABLE = "This form isn't taking responses any more.";
const STALE_LINK = "The link you opened has been replaced, so your answers can't be sent with it. Ask whoever sent it for a new one.";
const NOT_YOURS = "Some of these answers are for someone else to give. Reload the page and try again.";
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
    return { ok: true, title, message, reference: responseReference(newId("rsp")), edit: definition.settings.respondentEdit?.enabled ? editLink(slug, fakeEditLink()) : undefined, next: nextLink(slug, fakeNext(form)) };
  }

  const out = await responses().submit(form, { answers: submission?.answers ?? {}, resumeToken: submission?.resumeToken, signed: submission?.signed, prefilled: submission?.prefilled, today });
  if (!out.ok) {
    if (out.reason === "too_large") return { ok: false, message: TOO_LARGE };
    if (out.reason === "stale_link") return { ok: false, message: STALE_LINK };
    if (out.reason === "not_yours") return { ok: false, message: NOT_YOURS };
    return { ok: false, message: "Some answers need another look.", errors: out.errors };
  }
  return {
    ok: true,
    title: out.state.render(definition.settings.confirmation.title),
    message: out.state.render(definition.settings.confirmation.message),
    reference: out.reference,
    emailed: out.emailed,
    edit: out.edit ? editLink(slug, out.edit) : undefined,
    next: nextLink(slug, out.next),
  };
}

const editLink = (slug: string, { token, expiresAt }: EditLink) => ({ path: `/f/${slug}/edit/${token}`, expiresAt: expiresAt.toISOString() });
const nextLink = (slug: string, next: NextPart | null) => next ? { label: next.label, token: next.token, path: `/f/${slug}/part/${next.token}`, expiresAt: next.expiresAt.toISOString() } : undefined;
function fakeNext(form: PublishedForm): NextPart | null {
  const after = peopleOf(form.definition)[1];
  return after ? { label: after.label, token: randomBytes(32).toString("base64url"), expiresAt: new Date(Date.now() + form.definition.settings.saveAndResume.expiresDays * 86_400_000) } : null;
}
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
const TOO_MANY_LINKS = "That's a lot of emails in a short time. Copy the link instead, or try again in an hour.";

/** The address to send a link to, or why none is sent. */
async function mayEmail(form: PublishedForm, request: EmailLinkRequest): Promise<string | (EmailLinkResult & { ok: false })> {
  const to = typeof request?.email === "string" ? request.email.trim() : "";
  if (!isAddress(to)) return { ok: false, message: "Enter an email address like name@example.com." };
  if (spam.honeypotTripped(request.honeypot) || !spam.checkStamp(spamGuard.secret(), form.id, request.stamp).ok) return { ok: false, message: "The link couldn't be sent. Copy it instead, or reload the page and try again." };
  return to;
}
async function underLimit(form: PublishedForm, to: string): Promise<boolean> {
  const secret = spamGuard.secret();
  const visitor = await spamGuard.links.hit(spam.visitorKey(secret, `link ${form.id}`, await visitorIp()), LINKS_PER_VISITOR);
  return visitor.allowed && (await spamGuard.links.hit(spam.visitorKey(secret, "link address", to.toLowerCase()), LINKS_PER_ADDRESS)).allowed;
}

const tooMany = async (form: PublishedForm) => !(await spamGuard.edits.hit(spam.visitorKey(spamGuard.secret(), `edit ${form.id}`, await visitorIp()), EDITS_PER_VISITOR)).allowed;

/** Takes in a later person's part. As with an edit, their link is what lets them. */
export async function submitPart(slug: string, token: string, submission: RendererSubmission): Promise<SubmitResult> {
  const form = await findPublishedForm(db(), slug);
  if (!form) return { ok: false, message: UNAVAILABLE };
  if (await tooMany(form)) return { ok: false, message: "That's a lot of tries in a short time. Try again in an hour." };
  const out = await responses().submitPart(form, String(token), { answers: submission?.answers ?? {}, today: todayIn(form.definition.settings.timezone) });
  if (out.ok) {
    const { title, message } = form.definition.settings.confirmation;
    return { ok: true, title: out.state.render(title), message: out.state.render(message), reference: out.reference, emailed: out.emailed, next: nextLink(slug, out.next) };
  }
  if (out.reason === "invalid") return { ok: false, message: "Some answers need another look.", errors: out.errors };
  if (out.reason === "too_large") return { ok: false, message: TOO_LARGE };
  if (out.reason === "not_yours") return { ok: false, message: NOT_YOURS };
  return { ok: false, message: PART_REFUSED[out.reason] };
}

/** "Save and finish later" for a later person. The link stays the one they have. */
export async function savePart(slug: string, token: string, request: SaveRequest): Promise<SaveResult> {
  const form = await findPublishedForm(db(), slug);
  if (!form) return { ok: false, message: UNAVAILABLE };
  if (await tooMany(form)) return { ok: false, message: "That's a lot of saving in a short time. Try again in an hour." };
  const out = await responses().savePart(form, String(token), { answers: request?.answers ?? {}, lastPageId: request?.lastPageId, lastFieldId: request?.lastFieldId, today: todayIn(form.definition.settings.timezone) });
  if (out.ok) return { ok: true, token, path: `/f/${slug}/part/${token}`, expiresAt: out.expiresAt.toISOString() };
  if (out.reason === "too_large") return { ok: false, message: TOO_LARGE };
  if (out.reason === "not_yours") return { ok: false, message: NOT_YOURS };
  if (out.reason === "disabled") return { ok: false, message: "This form doesn't offer saving and finishing later." };
  return { ok: false, message: PART_REFUSED[out.reason] };
}

/** Emails the next person their link, for whoever has just sent the part before. */
export async function emailNextPart(slug: string, request: EmailLinkRequest): Promise<EmailLinkResult> {
  const mail = docketMail();
  const form = await findPublishedForm(db(), slug);
  if (!mail || !form || form.closed) return { ok: false, message: "Links can't be emailed from this form. Copy the link instead." };
  const token = String(request?.token ?? "");
  const to = await mayEmail(form, request);
  if (typeof to !== "string") return to;
  const open = await responses().openPart(form, token);
  if (!open.ok) return { ok: false, message: PART_REFUSED[open.reason] };
  if (!(await underLimit(form, to))) return { ok: false, message: TOO_MANY_LINKS };
  const sent = await mail.sendPartLink(open.form, slug, { token, expiresAt: open.expiresAt, label: open.person.label, to });
  if (!sent) return { ok: false, message: "The link couldn't be emailed just now. Copy it instead, or try again." };
  await responses().notePartEmail(form, token, to);
  return { ok: true };
}

/** Emails a link that was just made for this visitor. The address isn't stored or logged. */
export async function emailResumeLink(slug: string, request: EmailLinkRequest): Promise<EmailLinkResult> {
  const mail = docketMail();
  const form = await findPublishedForm(db(), slug);
  if (!mail || !form || form.closed) return { ok: false, message: "Links can't be emailed from this form. Copy the link instead." };
  const to = await mayEmail(form, request);
  if (typeof to !== "string") return to;
  // Only for answers really saved here, so this can't be used to send people anything else.
  const saved = await responses().resume(form, String(request.token ?? ""));
  if (!saved) return { ok: false, message: "That link no longer works. Save your answers again first." };
  if (!(await underLimit(form, to))) return { ok: false, message: TOO_MANY_LINKS };

  const sent = await mail.sendResumeLink(form, slug, { token: request.token, expiresAt: saved.expiresAt, to });
  return sent ? { ok: true } : { ok: false, message: "The link couldn't be emailed just now. Copy it instead, or try again." };
}
