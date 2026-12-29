"use server";

import { BOOKING_LIMITS, readHours, readSpecial } from "@platform/team/booking";
import { TeamError } from "@platform/team/server";
import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
import { validZone } from "@/lib/dates";
import { team } from "@/lib/platform";

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const number = (data: FormData, key: string) => (text(data, key).trim() ? Number(text(data, key)) : NaN);

export async function saveHours(data: FormData) {
  return attempt((s) => {
    const hours = DAY_NAMES.map((name, i) => {
      const day = readHours(text(data, `day${i}`));
      if (!day) throw new TeamError("invalid", `${name}: write the hours like 9:00 AM-12:30 PM or 13:30-17:00, with a comma between stretches, or leave it empty.`);
      return day;
    });
    const special = readSpecial(text(data, "special"));
    if (!special) throw new TeamError("invalid", `Days that are different: write one day a line, like 2027-05-04 10:00 AM-12:00 PM or 2027-05-05 off, each day once, and at most ${BOOKING_LIMITS.special} of them.`);
    return team().bookings.setAvailability(s, { special, tz: validZone(text(data, "tz")), hours, bufferBefore: number(data, "before"), bufferAfter: number(data, "after"), noticeHours: number(data, "notice") });
  });
}
export async function stopHours() {
  return attempt((s) => team().bookings.clearAvailability(s));
}

export async function savePage(id: string | null, data: FormData) {
  const result = await attempt((s) =>
    team().bookings.savePage(s, id, {
      title: text(data, "title"),
      slug: text(data, "slug"),
      intro: text(data, "intro"),
      location: text(data, "location"),
      mode: text(data, "mode"),
      hosts: data.getAll("host").map(String),
      durations: text(data, "durations").split(",").filter((x) => x.trim()).map(Number),
      daysAhead: number(data, "daysAhead"),
      tz: validZone(text(data, "tz")),
      mailboxId: text(data, "mailbox"),
      perDay: text(data, "perDay").trim() ? number(data, "perDay") : null,
      questions: data
        .getAll("question")
        .map(String)
        .flatMap((question, i) => (question.trim() ? [{ question: question.trim(), needed: data.getAll("needed").includes(String(i)) }] : [])),
    }),
  );
  if (result.error || id) return result;
  // The empty form again, with the new page above it.
  redirect("/calendar/booking");
}
export async function setPageOpen(id: string, isOpen: boolean) {
  return attempt((s) => team().bookings.setOpen(s, id, isOpen));
}
export async function removePage(id: string) {
  return attempt((s) => team().bookings.removePage(s, id));
}
export async function missedBooking(eventId: string, missed: boolean) {
  return attempt((s) => team().bookings.setMissed(s, eventId, missed));
}
export async function leavePage(id: string) {
  return attempt((s) => team().bookings.leavePage(s, id));
}
