"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { messageOf, requireSession } from "@/lib/guard";
import { inbox } from "@/lib/platform";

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
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** Closes the chosen responses in the inbox list without leaving it. */
export async function closeSelected(ids: string[]): Promise<BulkResult> {
  const session = await requireSession();
  try {
    const { changed, skipped } = await inbox().closeMany(session, ids);
    revalidatePath("/docket/responses");
    if (!changed.length) return { notice: "Nothing to close there." };
    return { notice: skipped.length ? `Closed ${count(changed.length, "response")}. ${count(skipped.length, "response")} already closed.` : `Closed ${count(changed.length, "response")}.` };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

/** Reopens the chosen responses in the inbox list without leaving it. */
export async function reopenSelected(ids: string[]): Promise<BulkResult> {
  const session = await requireSession();
  try {
    const { changed, skipped } = await inbox().reopenMany(session, ids);
    revalidatePath("/docket/responses");
    if (!changed.length) return { notice: "Nothing to reopen there." };
    return { notice: skipped.length ? `Reopened ${count(changed.length, "response")}. ${count(skipped.length, "response")} were already open.` : `Reopened ${count(changed.length, "response")}.` };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

/** Assigns the chosen responses to the signed-in person from the inbox list. */
export async function assignSelectedToMe(ids: string[]): Promise<BulkResult> {
  const session = await requireSession();
  try {
    const { changed } = await inbox().assignMany(session, ids, session.user.id);
    revalidatePath("/docket/responses");
    if (!changed.length) return { notice: "Those are already assigned to you." };
    return { notice: `Assigned ${count(changed.length, "response")} to you.` };
  } catch (e) {
    return { error: messageOf(e) };
  }
}
