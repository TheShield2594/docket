"use server";

import { spam } from "@platform/docket/server";
import { TeamError } from "@platform/team/server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { spamGuard, team, visitorIp } from "@/lib/platform";
import type { Times } from "../../[slug]/actions";

/** In an hour. */
const LOOKS_PER_VISITOR = 300;
const CHANGES_PER_VISITOR = 10;
const CHANGES_PER_BOOKING = 5;
const BUSY = "That's a lot of changes in a short time. Try again in an hour.";

export type ChangeResult = { ok: true } | { ok: false; message: string; /** The time went: others have to be fetched. */ taken?: boolean };

const hit = async (what: string, most: number) => (await spamGuard.bookings.hit(spam.visitorKey(spamGuard.secret(), what, await visitorIp()), most)).allowed;

export async function changeTimes(token: string, o: { from: string; days: number }): Promise<Times> {
  if (!(await hit("book look", LOOKS_PER_VISITOR))) return { error: "That's a lot of looking in a short time. Try again in an hour." };
  try {
    return { times: (await team().bookings.guestTimes(String(token), { from: String(o?.from), days: Number(o?.days) })).map((d) => d.toISOString()) };
  } catch (e) {
    if (e instanceof TeamError) return { error: e.message };
    throw e;
  }
}

async function change(token: string, run: () => Promise<void>): Promise<ChangeResult> {
  if (!(await hit("book change", CHANGES_PER_VISITOR)) || !(await spamGuard.bookings.hit(spam.visitorKey(spamGuard.secret(), "book changed", String(token)), CHANGES_PER_BOOKING)).allowed) return { ok: false, message: BUSY };
  try {
    await run();
  } catch (e) {
    if (e instanceof TeamError) return { ok: false, message: e.message, taken: e.code === "conflict" };
    throw e;
  }
  // The new invitation, or the cancellation. The worker tries again if this can't.
  after(() => team().mail.deliver().then(() => {}));
  revalidatePath(`/book/change/${token}`);
  return { ok: true };
}
export async function moveBooking(token: string, startsAt: string): Promise<ChangeResult> {
  return change(token, () => team().bookings.guestMove(String(token), new Date(String(startsAt))));
}
export async function cancelBooking(token: string): Promise<ChangeResult> {
  return change(token, () => team().bookings.guestCancel(String(token)));
}
