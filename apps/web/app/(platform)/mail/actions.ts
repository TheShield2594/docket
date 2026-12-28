"use server";

import { resolveFollowUp } from "@platform/team/mail-followup";
import { resolveSchedule } from "@platform/team/mail-schedule";
import { type Filing, FILINGS, TeamError, type MailState, type MailView, type Several, SIGN_IN_MINUTES, type SignInInput } from "@platform/team/server";
import { cookies } from "next/headers";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { attempt, maybe, text } from "@/lib/actions";
import { fromLocal } from "@/lib/dates";
import { requireSession } from "@/lib/guard";
import { SIGN_IN_COOKIE } from "@/lib/mail";
import { team } from "@/lib/platform";
import { snoozeUntil } from "@platform/team/snooze";
import { timeZone } from "@/lib/time";

/** Sends the outbox once the page has been answered, so nobody waits for a mail server. */
const sendSoon = () => after(() => team().mail.deliver().then(() => {}));

export async function compose(threadId: string | undefined, data: FormData) {
  const tz = await timeZone();
  const send = resolveSchedule({ preset: maybe(data, "sendPreset"), at: maybe(data, "sendAt") }, tz);
  if (send.error) return { error: send.error };
  const remind = resolveFollowUp({ preset: maybe(data, "remindPreset"), at: maybe(data, "remindAt") }, tz);
  if (remind.error) return { error: remind.error };
  let id = "";
  const result = await attempt(async (s) => {
    id = (
      await team().mail.compose(s, {
        mailboxId: text(data, "mailbox"),
        to: text(data, "to"),
        cc: maybe(data, "cc"),
        bcc: maybe(data, "bcc"),
        subject: text(data, "subject"),
        text: text(data, "text"),
        threadId,
        attachments: data.getAll("attachment").map(String),
        draft: data.has("draft") ? { id: text(data, "draft"), rev: text(data, "rev"), seen: maybe(data, "seen") } : undefined,
        sendAt: send.sendAt ?? undefined,
        remindIfNoReplyAt: remind.at ?? undefined,
      })
    ).threadId;
  });
  if (result.error) return result;
  if (!send.sendAt) sendSoon();
  if (!threadId) redirect(send.sendAt ? "/mail?view=scheduled" : `/mail/${id}`);
  return {};
}
/** Opens a draft with the message quoted and its files on it. */
export async function forward(messageId: string) {
  let id = "";
  const result = await attempt(async (s) => {
    id = await team().mail.forward(s, messageId);
  });
  if (result.error) return result;
  redirect(`/mail/new?draft=${id}`);
}
export async function discardDraft(id: string, rev: string) {
  return attempt((s) => team().mail.discardDraft(s, { id, rev }));
}
export async function retry(messageId: string) {
  const result = await attempt((s) => team().mail.retry(s, messageId));
  if (!result.error) sendSoon();
  return result;
}
/** Makes changes in the mail account once the page has been answered. The worker sees to any that fail. */
const changeSoon = () => after(() => team().mail.pushChanges().then(() => {}));

export async function setArchived(id: string, archived: boolean) {
  const result = await attempt((s) => team().mail.setArchived(s, id, archived));
  if (!result.error) changeSoon();
  return result;
}
export async function setFlagged(id: string, flagged: boolean) {
  const result = await attempt((s) => team().mail.setFlagged(s, id, flagged));
  if (!result.error) changeSoon();
  return result;
}
export async function setTrashed(id: string, trashed: boolean) {
  const result = await attempt((s) => team().mail.setTrashed(s, id, trashed));
  if (!result.error) changeSoon();
  return result;
}
export async function trashAndLeave(id: string) {
  const result = await setTrashed(id, true);
  if (result.error) return result;
  redirect("/mail");
}
/** Does one thing to several conversations: a filing, or `snooze:`, `label:` or `unlabel:` and which. */
/** How conversations were before something was done to them, or which were marked read. */
export type MailUndo = { states: MailState[] } | { unread: string[] };
type Filed = { error?: string; left?: string[]; undo?: MailUndo };

/** Puts conversations back as they were. */
export async function undoMail(undo: MailUndo): Promise<{ error?: string }> {
  const result = await attempt(async (s) => {
    if ("unread" in undo) return void (await team().mail.markSeveral(s, undo.unread.map(String), true));
    const at = (d: Date | null) => (d ? new Date(d) : null);
    const states = undo.states.slice(0, 200).map((x): MailState => ({ id: String(x.id), unread: !!x.unread, flagged: !!x.flagged, archivedAt: at(x.archivedAt), trashedAt: at(x.trashedAt), snoozedUntil: at(x.snoozedUntil), mutedAt: at(x.mutedAt), lastAt: new Date(x.lastAt) }));
    if (!(await team().mail.putBack(s, states)) && states.length) throw new TeamError("conflict", "New mail has come in since, so it was left as it is.");
  });
  if (!result.error) changeSoon();
  return result;
}
/** Marks everything unread that a list shows as read. */
export async function markAllRead(query: { mailboxId?: string | undefined; view?: MailView | undefined; labelId?: string | undefined; q?: string | undefined }): Promise<Filed> {
  let unread: string[] = [];
  const tz = await timeZone();
  const result = await attempt(async (s) => void (unread = await team().mail.markAllRead(s, { ...query, tz })));
  if (!result.error) changeSoon();
  return result.error ? result : { undo: { unread } };
}
/** Mutes a conversation for everyone who works from its mailbox, or hears about it again. */
export async function muteThread(id: string, on: boolean): Promise<Filed> {
  let states: MailState[] = [];
  const result = await attempt(async (s) => {
    states = await team().mail.statesOf(s, [id]);
    await team().mail.setMuted(s, id, on);
  });
  if (!result.error) changeSoon();
  return result.error ? result : { undo: { states } };
}
export async function blockSender(threadId: string, address: string) {
  const result = await attempt((s) => team().mail.blockSender(s, threadId, address));
  if (result.error) return result;
  changeSoon();
  redirect("/mail");
}
export async function addNote(threadId: string, data: FormData) {
  return attempt((s) => team().mail.addNote(s, threadId, text(data, "body")));
}
export async function saveRule(id: string | null, data: FormData) {
  const tz = await timeZone();
  const [put, snooze] = text(data, "put").split(":");
  return attempt((s) =>
    team().mail.saveRule(s, id, { mailboxId: text(data, "box") || null, from: text(data, "from"), subject: text(data, "subject"), labelId: text(data, "label") || null, addLabelId: text(data, "addLabel") || null, assigneeId: text(data, "assignee") || null, archive: put === "archive", snooze: put === "snooze" ? (snooze ?? null) : null, block: put === "block", read: data.has("read"), tz }),
  );
}
export async function removeRule(id: string) {
  return attempt((s) => team().mail.removeRule(s, id));
}
export async function saveSearch(q: string, view: string, mailboxId: string | undefined, data: FormData) {
  return attempt((s) => team().mail.saveSearch(s, { name: text(data, "name"), q, view, mailboxId }));
}
export async function removeSearch(id: string) {
  return attempt((s) => team().mail.removeSearch(s, id));
}

export async function fileSeveral(ids: string[], what: string): Promise<Filed> {
  const [verb, which = ""] = what.split(":") as [string, string?];
  const list = Array.isArray(ids) ? ids.map(String) : [];
  const tz = await timeZone();
  let came: Several | undefined;
  let states: MailState[] = [];
  const result = await attempt(async (s) => {
    const { mail } = team();
    if (verb !== "label" && verb !== "unlabel") states = await mail.statesOf(s, list);
    if (verb === "label" || verb === "unlabel") return void (came = await mail.setLabel(s, list, which, verb === "label"));
    if (verb === "snooze") {
      const until = snoozeUntil(which, tz);
      return void (came = await mail.fileAll(s, list, until ? { until } : "inbox"));
    }
    const filing = FILINGS.find((f): f is Filing => f === verb);
    if (filing) came = await mail.fileAll(s, list, filing);
  });
  if (result.error) return result;
  changeSoon();
  const left: string[] = (came as Several | undefined)?.left ?? [];
  const undo = { states: states.filter((x) => !left.includes(x.id)) };
  if (!came?.left.length) return { undo };
  return { undo, left: came.left, error: `${came.left.length === 1 ? "One conversation was" : `${came.left.length} conversations were`} left as before. ${came.why}` };
}
export async function snooze(id: string, data: FormData) {
  const tz = await timeZone();
  const at = text(data, "at");
  const result = await attempt((s) => team().mail.snooze(s, id, snoozeUntil(text(data, "until"), tz) ?? fromLocal(at, tz)));
  if (result.error) return result;
  changeSoon();
  redirect("/mail");
}
export async function unsnooze(id: string) {
  return attempt((s) => team().mail.snooze(s, id, null));
}
export async function setLabel(threadId: string, labelId: string, on: boolean) {
  return attempt((s) => team().mail.setLabel(s, [threadId], labelId, on));
}
/** Makes a label, and puts it on a conversation if one is given. */
export async function addLabel(threadId: string | undefined, shared: boolean | undefined, data: FormData) {
  return attempt(async (s) => {
    const id = await team().mail.addLabel(s, { name: text(data, "name"), shared: shared ?? data.get("shared") === "on" });
    if (threadId) await team().mail.setLabel(s, [threadId], id, true);
  });
}
export async function renameLabel(id: string, data: FormData) {
  return attempt((s) => team().mail.renameLabel(s, id, text(data, "name")));
}
export async function removeLabel(id: string) {
  return attempt((s) => team().mail.removeLabel(s, id));
}
export async function setWritesBack(mailboxId: string, on: boolean) {
  return attempt((s) => team().mail.setWritesBack(s, mailboxId, on));
}
export async function settleChanges(mailboxId: string, again: boolean) {
  const result = await attempt((s) => team().mail.settleChanges(s, mailboxId, again));
  if (!result.error && again) changeSoon();
  return result;
}
export async function archiveAndLeave(id: string) {
  const result = await setArchived(id, true);
  if (result.error) return result;
  redirect("/mail");
}
export async function markUnread(id: string) {
  const result = await attempt((s) => team().mail.setUnread(s, id, true));
  if (result.error) return result;
  changeSoon();
  redirect("/mail");
}
/** Called when a thread is opened. Viewers can look without marking it read for the team. */
export async function openThread(id: string, canEdit: boolean) {
  const s = await requireSession();
  if (canEdit && (await team().mail.setUnread(s, id, false))) changeSoon();
  await team().inbox.markSeen(s, [{ kind: "thread", id }]);
}
export async function assignThread(id: string, data: FormData) {
  return attempt((s) => team().mail.assign(s, id, text(data, "assignee") || null));
}
export async function checkMail() {
  return attempt((s) => team().mail.check(s));
}
/** Sends the person to their mail provider to sign in. They come back to /api/mail/oauth/callback. */
async function signIn(input: SignInInput) {
  let to = "";
  const result = await attempt(async (s) => {
    const { url, ticket } = await team().mail.startSignIn(s, input);
    (await cookies()).set(SIGN_IN_COOKIE, ticket, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/mail/oauth", maxAge: SIGN_IN_MINUTES * 60 });
    to = url;
  });
  if (result.error) return result;
  redirect(to);
}
export async function reconnectMailbox(id: string) {
  return signIn({ mailboxId: id });
}
export async function addMailbox(data: FormData) {
  const kind = text(data, "kind");
  if (kind !== "imap" && kind !== "local") return signIn({ provider: kind, name: text(data, "name"), shared: data.get("shared") === "on" });
  const server = (kind: "imap" | "smtp", direct: number) => {
    const port = Number(text(data, `${kind}Port`));
    return { host: text(data, `${kind}Host`).trim(), port, secure: port === direct };
  };
  const result = await attempt((s) =>
    team().mail.addMailbox(s, {
      name: text(data, "name"),
      address: text(data, "address"),
      shared: data.get("shared") === "on",
      server: kind === "imap" ? { user: text(data, "user").trim(), password: text(data, "password"), imap: server("imap", 993), smtp: server("smtp", 465) } : undefined,
    }),
  );
  if (result.error) return result;
  const session = await requireSession();
  after(() => team().mail.check(session));
  redirect("/mail");
}
export async function removeMailbox(id: string) {
  return attempt((s) => team().mail.removeMailbox(s, id));
}
/** Cancels a scheduled message, keeping it as a draft for its author. */
export async function cancelScheduled(messageId: string, keepDraft = true) {
  return attempt((s) => team().mail.cancelScheduled(s, messageId, keepDraft));
}
/** Moves a scheduled message to another preset or custom time. */
export async function rescheduleScheduled(messageId: string, data: FormData) {
  const tz = await timeZone();
  const parsed = resolveSchedule({ preset: maybe(data, "preset"), at: maybe(data, "at") }, tz);
  if (parsed.error) return { error: parsed.error };
  if (!parsed.sendAt) return { error: "Choose when to send it." };
  return attempt((s) => team().mail.rescheduleScheduled(s, messageId, parsed.sendAt!));
}
/** Saves a mailbox's signature. */
export async function setSignature(mailboxId: string, data: FormData) {
  return attempt((s) => team().mail.setSignature(s, mailboxId, text(data, "signature")));
}
const snippetFields = (data: FormData) => ({ title: text(data, "title"), shortcut: text(data, "shortcut"), subject: text(data, "subject"), body: text(data, "body"), shared: data.get("shared") === "on" });
export async function addSnippet(data: FormData) {
  return attempt((s) => team().mail.addSnippet(s, snippetFields(data)));
}
export async function updateSnippet(id: string, data: FormData) {
  return attempt((s) => team().mail.updateSnippet(s, id, snippetFields(data)));
}
export async function removeSnippet(id: string) {
  return attempt((s) => team().mail.removeSnippet(s, id));
}
/** Sets or clears "remind me if no reply" on a conversation. */
export async function setFollowUp(threadId: string, data: FormData) {
  const tz = await timeZone();
  const preset = text(data, "preset");
  const at = maybe(data, "at") ?? "";
  if (preset === "none") return attempt((s) => team().mail.clearFollowUp(s, threadId));
  if (!preset && !at.trim()) return { error: "Choose when to be reminded." };
  const parsed = resolveFollowUp({ preset, at }, tz);
  if (parsed.error || !parsed.at) return { error: parsed.error ?? "Choose when to be reminded." };
  return attempt((s) => team().mail.setFollowUp(s, threadId, parsed.at!));
}
export async function clearFollowUp(threadId: string) {
  return attempt((s) => team().mail.clearFollowUp(s, threadId));
}
