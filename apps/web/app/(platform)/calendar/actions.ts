"use server";

import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
import { fromLocal } from "@/lib/dates";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

export async function saveEvent(id: string | null, data: FormData) {
  const tz = await timeZone();
  let to = id;
  const result = await attempt(async (s) => {
    const input = { title: text(data, "title"), location: text(data, "location"), body: text(data, "body"), startsAt: fromLocal(text(data, "starts"), tz), endsAt: fromLocal(text(data, "ends"), tz), attendees: data.getAll("attendee").map(String) };
    if (id) await team().events.update(s, id, input);
    else to = (await team().events.create(s, input)).id;
  });
  if (result.error) return result;
  redirect(`/calendar/${to}`);
}
export async function deleteEvent(id: string) {
  const result = await attempt((s) => team().events.remove(s, id));
  if (result.error) return result;
  redirect("/calendar");
}
