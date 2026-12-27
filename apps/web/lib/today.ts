/** What belongs on somebody's Today page. No server imports, so tests can reach it. */
import type { EventItem, InboxItem, TaskListItem } from "@platform/team/server";
import { dayOf } from "./dates";

type Event = Pick<EventItem, "startsAt" | "endsAt" | "allDay" | "attendees" | "ownerId" | "answer">;

/** All-day events run from midnight to midnight UTC, so in other zones they overlap the days beside them. */
const isOn = (e: Event, today: string) => !e.allDay || (dayOf(e.startsAt, "UTC") <= today && today < dayOf(e.endsAt, "UTC"));

/** Events somebody is asked to, ones in their own calendar, and ones for nobody in particular. Not those they said no to. */
export const isMyEvent = (e: Event, me: string, today: string): boolean => isOn(e, today) && e.answer !== "declined" && (!e.attendees.length || e.attendees.includes(me) || e.ownerId === me);

export const isOver = (e: Pick<Event, "endsAt" | "allDay">, now: Date): boolean => !e.allDay && e.endsAt <= now;

/** Due today or before. One that's nobody's is on the list of whoever made it. */
export const isMyDue = (t: Pick<TaskListItem, "dueOn" | "assigneeId" | "createdBy">, me: string, today: string): boolean => !!t.dueOn && t.dueOn <= today && (t.assigneeId ?? t.createdBy) === me;

/** What's in the inbox, without the tasks and events the page already shows. */
export function stillWaiting<T extends Pick<InboxItem, "kind" | "entityId">>(items: T[], tasks: { id: string }[], events: { id: string }[]): T[] {
  const shown = new Set([...tasks.map((t) => `task:${t.id}`), ...events.map((e) => `event:${e.id}`)]);
  return items.filter((n) => !shown.has(`${n.kind}:${n.entityId}`));
}
