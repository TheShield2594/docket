"use server";

import { MAX_TIMES, type Frequency, type Repeat } from "@platform/team/repeat";
import type { EventScope } from "@platform/team/server";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { attempt, maybe, text } from "@/lib/actions";
import { fromLocal, validZone } from "@/lib/dates";
import { team } from "@/lib/platform";

/** Sends invitations once the page has been answered. The worker tries again if this can't. */
const sendSoon = () => after(() => team().mail.deliver().then(() => {}));

/** Undefined when the form doesn't have it: then it stays as it is. */
function repeatOf(data: FormData): Repeat | null | undefined {
  const freq = maybe(data, "repeat");
  if (freq === undefined) return undefined;
  if (!freq) return null;
  const every = Number(text(data, "every"));
  return text(data, "stops") === "count" ? { freq: freq as Frequency, every, count: Math.min(Number(text(data, "count")), MAX_TIMES + 1) } : { freq: freq as Frequency, every, until: text(data, "until") };
}

/** `at` is the time the form was opened for, when the event repeats. */
export async function saveEvent(id: string | null, at: string | null, data: FormData) {
  const tz = validZone(text(data, "tz"));
  let to = "";
  const result = await attempt(async (s) => {
    const input = {
      title: text(data, "title"),
      location: text(data, "location"),
      body: text(data, "body"),
      startsAt: fromLocal(text(data, "starts"), tz),
      endsAt: fromLocal(text(data, "ends"), tz),
      tz,
      attendees: data.getAll("attendee").map(String),
      repeat: repeatOf(data),
      guests: maybe(data, "guests"),
      mailboxId: text(data, "mailbox") || undefined,
    };
    if (id) {
      const now = await team().events.update(s, id, input, { scope: scopeOf(text(data, "scope")), at: at ? new Date(at) : undefined });
      to = `${now.id}${now.at ? `?at=${now.at.toISOString()}` : ""}`;
    } else to = (await team().events.create(s, input)).id;
  });
  if (result.error) return result;
  sendSoon();
  redirect(`/calendar/${to}`);
}

const scopeOf = (x: string): EventScope => (x === "this" || x === "following" ? x : "all");

export async function deleteEvent(id: string, scope: EventScope, at: string | null, back: string) {
  const result = await attempt((s) => team().events.remove(s, id, { scope: scopeOf(scope), at: at ? new Date(at) : undefined }));
  if (result.error) return result;
  sendSoon();
  redirect(back);
}
