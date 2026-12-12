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
