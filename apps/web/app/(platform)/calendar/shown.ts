import type { EventItem } from "@platform/team/server";
import type { GridEvent } from "@/lib/calendar-grid";

/** An event as the calendar draws it for this person. */
export const shownTo =
  (me: string, canEdit: boolean) =>
  (e: EventItem): GridEvent => {
    const mayMove = canEdit && (e.calendarId === null || (e.createdBy === me && !e.remote?.locked));
    return {
    id: e.id,
    at: e.rule ? e.at!.toISOString() : null,
    href: e.href,
    title: e.title,
    location: e.location,
    starts: e.startsAt.toISOString(),
    ends: e.endsAt.toISOString(),
    allDay: e.allDay,
    isMine: e.attendees.includes(me),
    isPrivate: e.ownerId !== null,
    declined: e.answer === "declined",
    unanswered: e.answer === "asked",
    colour: e.colour,
    canMove: mayMove && !e.allDay,
    canMoveDay: mayMove,
    category: e.category,
    calendar: e.teamCalendar,
    told: !!e.outside,
    };
  };
