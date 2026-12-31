"use server";

import type { Session } from "@platform/auth";
import type { ManyResult } from "@platform/docket/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { messageOf, requireSession } from "@/lib/guard";
import { isAddress } from "@platform/mail";
import { docketMail, inbox } from "@/lib/platform";

const text = (data: FormData, key: string) => String(data.get(key) ?? "");
const page = (id: string) => `/docket/responses/${id}`;

/** Runs a change, then returns to the response with a one-line result. */
async function act(id: string, run: () => Promise<unknown>, done: string, anchor = "") {
  let to: string;
  try {
    await run();
    revalidatePath("/docket/responses");
    to = `${page(id)}?notice=${encodeURIComponent(done)}${anchor}`;
  } catch (e) {
    to = `${page(id)}?error=${encodeURIComponent(messageOf(e))}${anchor}`;
  }
  redirect(to);
}

export async function setStatus(id: string, data: FormData) {
  const session = await requireSession();
  await act(id, () => inbox().setStatus(session, id, text(data, "status")), "Stage changed.");
}

export async function decide(id: string, data: FormData) {
  const session = await requireSession();
  await act(id, () => inbox().decide(session, id, text(data, "outcome"), text(data, "reason")), "Decision recorded.");
}

export async function undoDecision(id: string) {
  const session = await requireSession();
  await act(id, () => inbox().undoDecision(session, id), "Decision undone. It's still in the activity log.");
}

export async function assign(id: string, data: FormData) {
  const session = await requireSession();
  const to = text(data, "assignee");
  await act(id, () => inbox().assign(session, id, to || null), to ? "Assigned." : "Unassigned.");
}

export async function assignToMe(id: string) {
  const session = await requireSession();
  await act(id, () => inbox().assign(session, id, session.user.id), "Assigned to you.");
}

export async function close(id: string) {
  const session = await requireSession();
  await act(id, () => inbox().close(session, id), "Closed. It keeps its stage and decision if you reopen it.");
}

export async function reopen(id: string) {
  const session = await requireSession();
  await act(id, () => inbox().reopen(session, id), "Reopened.");
}

export async function addNote(id: string, data: FormData) {
  const session = await requireSession();
  await act(id, () => inbox().addNote(session, id, text(data, "body")), "Note added.", "#notes");
}

export async function editNote(id: string, noteId: string, data: FormData) {
  const session = await requireSession();
  await act(id, () => inbox().editNote(session, noteId, text(data, "body")), "Note changed.", "#notes");
}

export async function removeResponse(id: string, data: FormData) {
  const session = await requireSession();
  if (text(data, "confirm") !== "yes") redirect(`${page(id)}?error=${encodeURIComponent("Tick the box to confirm the deletion.")}`);
  try {
    await inbox().remove(session, id);
  } catch (e) {
    redirect(`${page(id)}?error=${encodeURIComponent(messageOf(e))}`);
  }
  revalidatePath("/docket/responses");
  redirect(`/docket/responses?notice=${encodeURIComponent("The response was deleted.")}`);
}

/** The second step of redacting: the choice has been checked, and the box ticked. */
export async function redact(id: string, data: FormData) {
  const session = await requireSession();
  if (text(data, "confirm") !== "yes") redirect(`${page(id)}?error=${encodeURIComponent("Nothing was redacted. Tick the box to confirm it.")}`);
  const fields = data.get("all") === "1" ? ("all" as const) : data.getAll("field").map(String);
  await act(id, () => inbox().redact(session, id, { fields, notes: data.get("notes") === "1" }), "Redacted. What was there is gone for good.");
}

export interface BulkResult {
  notice?: string;
  error?: string;
  /** Those it couldn't be done to, and why. */
  failed?: { id: string; reference: string; message: string }[];
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** Does one thing to the chosen responses without leaving the list. Those it can't be done to are named. */
async function bulk(run: (session: Session) => Promise<ManyResult>, done: (n: string) => string): Promise<BulkResult> {
  const session = await requireSession();
  try {
    const { changed, failed } = await run(session);
    revalidatePath("/docket/responses");
    return { ...(changed.length ? { notice: done(count(changed.length, "response")) } : {}), failed };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

export const closeSelected = async (ids: string[]) => bulk((s) => inbox().closeMany(s, ids), (n) => `Closed ${n}.`);
export const reopenSelected = async (ids: string[]) => bulk((s) => inbox().reopenMany(s, ids), (n) => `Reopened ${n}.`);
/** To a member, or to nobody with "". */
export const assignSelected = async (ids: string[], userId: string) => bulk((s) => inbox().assignMany(s, ids, userId || null), (n) => (userId ? `Assigned ${n}.` : `Unassigned ${n}.`));
export const assignSelectedToMe = async (ids: string[]) => bulk((s) => inbox().assignMany(s, ids, s.user.id), (n) => `Assigned ${n} to you.`);
export const moveSelected = async (ids: string[], status: string) => bulk((s) => inbox().moveMany(s, ids, status), (n) => `Moved ${n}.`);

export type Invited = { ok: true; url: string; /** The address it was emailed to. */ sent?: string; warning?: string } | { ok: false; message: string };

/** Makes a new link for whoever's turn it is to fill in their part, and emails it if there's an address. */
export async function invite(id: string, email: string): Promise<Invited> {
  const session = await requireSession();
  const to = String(email).trim();
  const mail = docketMail();
  if (to && (!mail || !isAddress(to))) return { ok: false, message: mail ? "Enter an email address like name@example.com." : "This platform doesn't send mail. Copy the link instead." };
  try {
    const { link, slug, definition } = await inbox().invite(session, id, to || null);
    revalidatePath(page(id));
    const url = `${(process.env.APP_URL ?? "").replace(/\/+$/, "")}/f/${slug}/part/${link.token}`;
    if (!to) return { ok: true, url };
    return (await mail!.sendPartLink({ definition }, slug, { ...link, to })) ? { ok: true, url, sent: to } : { ok: true, url, warning: "The link was made, but it couldn't be emailed. Copy it instead." };
  } catch (e) {
    return { ok: false, message: messageOf(e) };
  }
}
