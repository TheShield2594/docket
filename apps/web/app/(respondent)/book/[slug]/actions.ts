"use server";

import { spam } from "@platform/docket/server";
import { TeamError } from "@platform/team/server";
import { after } from "next/server";
import { spamGuard, team, visitorIp } from "@/lib/platform";

export type Times = { times: string[] } | { error: string };
export interface BookRequest {
  minutes: number;
  startsAt: string;
  name: string;
  email: string;
  note: string;
  answers: string[];
  /** The questions they're for, as they were shown. */
  asked: string[];
  stamp: string;
  trap: string;
}
export type BookResult = { ok: true; with: string[]; startsAt: string; endsAt: string } | { ok: false; message: string; /** The time went: others have to be fetched. */ taken?: boolean };

/** In an hour. Looking takes a request for every two weeks, so there's room for that. */
const LOOKS_PER_VISITOR = 300;
const BOOKINGS_PER_VISITOR = 5;
const BOOKINGS_PER_ADDRESS = 3;

/** Only when it's open. Nothing about what's there otherwise. */
export async function openTimes(slug: string, o: { minutes: number; from: string; days: number }): Promise<Times> {
  if (!(await spamGuard.bookings.hit(spam.visitorKey(spamGuard.secret(), "book look", await visitorIp()), LOOKS_PER_VISITOR)).allowed) return { error: "That's a lot of looking in a short time. Try again in an hour." };
  try {
    return { times: (await team().bookings.openTimes(slug, { minutes: Number(o?.minutes), from: String(o?.from), days: Number(o?.days) })).map((d) => d.toISOString()) };
  } catch (e) {
    if (e instanceof TeamError) return { error: e.message };
    throw e;
  }
}

export async function book(slug: string, r: BookRequest): Promise<BookResult> {
  const secret = spamGuard.secret();
  const text = (x: unknown) => (typeof x === "string" ? x : "");
  if (spam.honeypotTripped(r?.trap) || !spam.checkStamp(secret, `book ${slug}`, r?.stamp).ok) return { ok: false, message: "That couldn't be sent. Reload the page and try again." };
  const visitor = await spamGuard.bookings.hit(spam.visitorKey(secret, "book", await visitorIp()), BOOKINGS_PER_VISITOR);
  if (!visitor.allowed || !(await spamGuard.bookings.hit(spam.visitorKey(secret, "book address", text(r.email).trim().toLowerCase()), BOOKINGS_PER_ADDRESS)).allowed) return { ok: false, message: "That's a lot of bookings in a short time. Try again in an hour." };
  try {
    const b = await team().bookings.book(slug, { minutes: Number(r.minutes), startsAt: new Date(text(r.startsAt)), name: text(r.name), email: text(r.email), note: text(r.note), answers: Array.isArray(r.answers) ? r.answers.slice(0, 50).map(text) : [], asked: Array.isArray(r.asked) ? r.asked.slice(0, 50).map(text) : [] });
    // The invitation. The worker tries again if this can't.
    after(() => team().mail.deliver().then(() => {}));
    return { ok: true, with: b.with, startsAt: b.startsAt.toISOString(), endsAt: b.endsAt.toISOString() };
  } catch (e) {
    if (e instanceof TeamError) return { ok: false, message: e.message, taken: e.code === "conflict" };
    throw e;
  }
}
