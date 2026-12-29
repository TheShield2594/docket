import { isAnswer } from "@platform/team/calendar";
import type { EventScope, GuestView } from "@platform/team/server";
import type { Metadata } from "next";
import Link from "@/components/link";
import { CallLink } from "@/components/call-link";
import { ActionButton, ActionForm } from "@/components/forms";
import { Mute } from "@/components/mute";
import { Linked } from "@/components/record";
import { Rich } from "@/components/rich";
import { Seen } from "@/components/shell";
import { dayOf, fullDate, localInput, timeOnly } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { PlanButton } from "../../today/plan";
import { missedBooking } from "../booking/actions";
import { answerEvent, answerInvitation, changeEvery, deleteEvent, deleteEvery, inviteThere, saveTemplate } from "../actions";
import { EventForm } from "../form";
import { AnswerChoice, ReminderChoice } from "./choices";

type Props = { params: Promise<{ eventId: string }>; searchParams: Promise<Record<string, string | undefined>> };

const longDay = (day: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const ANSWERS: Record<GuestView["status"], string> = { asked: "no answer yet", accepted: "coming", tentative: "might come", declined: "not coming" };

async function load({ params, searchParams }: Props) {
  const session = await requireSession();
  const { at } = await searchParams;
  return { session, ...(await orNotFound(team().events.get(session, (await params).eventId, at ? new Date(at) : undefined))) };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  return { title: (await load(props)).event.title };
}

export default async function EventPage(props: Props) {
  const [{ session, event: e, people, answer, reminder, series, guests, mailbox, locked, calendar, linked, team: inTeam, meeting }, tz] = await Promise.all([load(props), timeZone()]);
  const clock = await hourClock();
  const today = dayOf(new Date(), tz);
  const main = { kind: "event", id: series?.id ?? e.id };
  const isToday = e.allDay ? dayOf(e.startsAt, "UTC") <= today && today < dayOf(e.endsAt, "UTC") : dayOf(e.startsAt, tz) <= today && today <= dayOf(new Date(e.endsAt.getTime() - 1), tz);
  const onPlan = isToday && (await team().day.has(session, main, today));
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const [teams, categories, calling, booked, settings] = await Promise.all([team().teamCalendars.list(session), role === "viewer" ? [] : team().events.categories(session), team().calls.underWay(session, e.id), team().bookings.of(session, series?.id ?? e.id), team().events.settings(session)]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const boxes = role === "viewer" ? [] : (await team().mail.mailboxes(session)).filter((b) => b.transport === "imap");
  const isPrivate = e.ownerId !== null;
  // The last day of an all-day event is the one before it ends.
  const [firstDay, lastDay] = [dayOf(e.startsAt, "UTC"), dayOf(new Date(e.endsAt.getTime() - 1), "UTC")];
  const theirs = calendar !== null && !calendar.mine;
  const sameDay = dayOf(e.startsAt, tz) === dayOf(e.endsAt, tz);
  const month = `/calendar?day=${dayOf(e.startsAt, e.allDay ? "UTC" : tz)}`;
  // Whoever keeps it in their own calendar answers there. Nobody has to answer about what they made themselves.
  const theirAnswer = calendar?.answer ?? null;
  const choice = theirAnswer ?? (people.length > 1 || (answer && e.createdBy !== session.user.id) ? answer : null);
  const over = e.endsAt.getTime() < Date.now();
  // A time changed on its own has its own page; the others are this event at a time.
  const own = e.seriesId !== null;
  const at = own ? null : (e.at?.toISOString() ?? null);
  // A repeating event keeps to one clock, so that's the one to change it by.
  const zone = series?.tz ?? tz;
  const told = guests.length === 0 ? "" : locked ? " Guests won't be told: they were invited from a mailbox you don't use." : mailbox ? " Guests will be sent a cancellation. If it can't be delivered, Mail says so." : " Guests won't be told: the mailbox that invited them is gone.";
  const remove = (scope: EventScope, label: string, ask: string) => (
    <ActionButton action={deleteEvent.bind(null, e.id, scope, at, month)} className="quiet danger" confirm={`${ask}${told}`}>
      {label}
    </ActionButton>
  );
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "event", id: e.id }])} on={e.id} />
      <p className="crumb">
        <Link href={month} data-hotkey="u">
          Calendar
        </Link>
      </p>
      <h1>{e.title}</h1>
      <div className="record">
        <div className="record__main">
          <dl className="facts">
            <div>
              <dt>When</dt>
              <dd>
                {e.allDay ? `${longDay(firstDay)}${lastDay === firstDay ? "" : ` to ${longDay(lastDay)}`}, all day` : `${fullDate(e.startsAt, tz, clock)} to ${sameDay ? timeOnly(e.endsAt, tz, clock) : fullDate(e.endsAt, tz, clock)}`}
              </dd>
            </div>
            {series && (
              <div>
                <dt>Repeats</dt>
                <dd>
                  {series.text}
                  {series.tz !== tz && ` (${series.tz.replaceAll("_", " ")} time)`}
                  {own && (
                    <>
                      . This time was changed on its own. <Link href={`/calendar/${series.id}`}>See the next one</Link>
                    </>
                  )}
                </dd>
              </div>
            )}
            {e.location && (
              <div>
                <dt>Where</dt>
                <dd>{e.location}</dd>
              </div>
            )}
            <div>
              <dt>Who</dt>
              <dd>
                {people.length === 0
                  ? "Nobody yet"
                  : people.length === 1 && !choice
                    ? people[0]!.name
                    : (
                        <ul className="plain who">
                          {people.map((p) => (
                            <li key={p.id}>
                              {p.name} <span className={`answer answer--${p.status}`}>{ANSWERS[p.status]}</span>
                            </li>
                          ))}
                        </ul>
                      )}
              </dd>
            </div>
            <div>
              <dt>Seen by</dt>
              <dd>{isPrivate ? "Only you" : inTeam ? <><span className={`dot dot--tint is-${inTeam.colour}`} aria-hidden="true" /> {inTeam.name}, a calendar for {inTeam.everyone ? "everyone in the workspace" : "the people in it"}</> : "Everyone in the workspace"}</dd>
            </div>
            {e.category && (
              <div>
                <dt>Category</dt>
                <dd>
                  <Link href={`/calendar?category=${encodeURIComponent(e.category)}`}>{e.category}</Link>
                </dd>
              </div>
            )}
            {meeting && !e.allDay && (
              <div>
                <dt>Online</dt>
                <dd>
                  <a href={meeting} target="_blank" rel="noopener noreferrer" className="button">
                    Join<span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </dd>
              </div>
            )}
            {booked && (
              <div>
                <dt>Booked</dt>
                <dd>
                  {booked.page ? `On the page “${booked.page}”` : "On a page that's been deleted"}
                  {booked.cancelled && ". The guest cancelled it"}
                  {booked.missed && ". The guest didn't come"}
                  {booked.answers.map((a, i) => (
                    <span key={i} className="booked">
                      {a.question} {a.answer || "No answer"}
                    </span>
                  ))}
                  {booked.note && <span className="booked">{booked.note}</span>}
                  {role !== "viewer" && !booked.cancelled && e.startsAt.getTime() < Date.now() && e.attendees.includes(session.user.id) && (
                    <ActionButton action={missedBooking.bind(null, series?.id ?? e.id, !booked.missed)} className="quiet">
                      {booked.missed ? "They did come" : "They didn't come"}
                    </ActionButton>
                  )}
                </dd>
              </div>
            )}
            {team().calls.offered && (
              <div>
                <dt>Call</dt>
                <dd>
                  <CallLink id={e.id} underWay={calling} />
                </dd>
              </div>
            )}
            {calendar && (
              <div>
                <dt>Calendar</dt>
                <dd>
                  {calendar.mine ? `Your ${calendar.name} Calendar (${calendar.address})` : `${calendar.owner}'s ${calendar.name} Calendar`}
                  {calendar.url && (
                    <>
                      . <a href={calendar.url} target="_blank" rel="noreferrer">Open it there</a>
                    </>
                  )}
                </dd>
              </div>
            )}
          </dl>
          {choice && !over && (
            <AnswerChoice key={`${e.href} ${choice}`} now={isAnswer(choice) ? choice : null} repeating={!theirAnswer && series !== null} answer={theirAnswer ? answerInvitation.bind(null, e.id) : answerEvent.bind(null, e.id, at)} />
          )}
          {e.body && <Rich text={e.body} />}
          {calendar?.mine && calendar.problem && <p className="form-error">Your last change didn&apos;t reach {calendar.name}. {calendar.problem}</p>}
          {calendar?.mine && calendar.waiting && <p className="note">Your last change is on its way to {calendar.name}.</p>}
          {role !== "viewer" && theirs && <p className="note">This is in {calendar.owner}&apos;s own calendar, so only they can change it.</p>}
          {role !== "viewer" && calendar?.mine && (calendar.locked || calendar.keepBody) && <p className="note">{calendar.locked ? `${calendar.name} only lets this event be changed there. You can still choose who sees it here.` : `The details can only be changed in ${calendar.name}. The rest can be changed here.`}</p>}
          {role !== "viewer" && !locked && !theirs && (
            <details className="edit" key={e.href}>
              <summary>{calendar?.locked ? "Choose who sees it" : "Edit event"}</summary>
              <EventForm
                id={e.id}
                at={at}
                tz={zone}
                boxes={boxes}
                teams={calendar ? [] : teams}
                team={e.teamCalendarId}
                category={e.category}
                categories={categories}
                members={members}
                value={{ title: e.title, location: e.location, body: e.body, starts: e.allDay ? firstDay : localInput(e.startsAt, zone), ends: e.allDay ? lastDay : localInput(e.endsAt, zone), attendees: e.attendees }}
                allDay={e.allDay}
                canSwitch={!series && !calendar}
                exact={[e.startsAt.toISOString(), e.endsAt.toISOString()]}
                isPrivate={isPrivate}
                canHide={!own && e.createdBy === session.user.id}
                fixed={calendar?.locked ? "all" : calendar?.keepBody ? "body" : undefined}
                series={own || calendar ? null : { repeat: series?.repeat ?? null, guests: guests.map((g) => (g.name ? `${g.name.replace(/[",;<>]/g, "")} <${g.email}>` : g.email)).join("\n"), mailbox: mailbox?.id ?? null }}
              />
            </details>
          )}
          {calendar?.mine && calendar.repeats && !calendar.locked && role !== "viewer" && (
            <details className="edit">
              <summary>Change every time</summary>
              <ActionForm action={changeEvery.bind(null, e.id, e.allDay)} className="fields">
                <input type="hidden" name="tz" value={tz} />
                <input type="hidden" name="startsWas" value={e.allDay ? e.startsAt.toISOString() : `${localInput(e.startsAt, tz)} ${e.startsAt.toISOString()}`} />
                <input type="hidden" name="endsWas" value={e.allDay ? e.endsAt.toISOString() : `${localInput(e.endsAt, tz)} ${e.endsAt.toISOString()}`} />
                <label>
                  Title
                  <input name="title" required maxLength={200} defaultValue={e.title} autoComplete="off" />
                </label>
                <div className="fields__row">
                  {!e.allDay && (
                    <>
                      <label>
                        Starts
                        <input name="starts" type="datetime-local" required defaultValue={localInput(e.startsAt, tz)} />
                      </label>
                      <label>
                        Ends
                        <input name="ends" type="datetime-local" required defaultValue={localInput(e.endsAt, tz)} />
                      </label>
                    </>
                  )}
                  <label>
                    Place
                    <input name="location" maxLength={200} defaultValue={e.location} autoComplete="off" />
                  </label>
                </div>
                {calendar.keepBody ? (
                  <input type="hidden" name="body" value={e.body} />
                ) : (
                  <label>
                    Details
                    <textarea name="body" rows={3} defaultValue={e.body} />
                  </label>
                )}
                <p className="note">This changes it in {calendar.name} at once, for every time, past ones too. They can move to another hour, but not to another day.</p>
                <button className="button--primary">Change every time</button>
              </ActionForm>
            </details>
          )}
          {role !== "viewer" && locked && <p className="note">Guests were invited to this from a mailbox you don&apos;t use, so only people who use it can change this event.</p>}
        </div>
        <aside className="record__side" aria-label="Details">
          {!over && (e.attendees.includes(session.user.id) || (e.attendees.length === 0 && e.createdBy === session.user.id)) && !e.allDay && (
            <ReminderChoice id={e.id} now={reminder && (reminder.minutes === null ? [] : [reminder.minutes, ...(reminder.more ?? [])])} usual={settings.remind} />
          )}
          {calendar?.mine && (calendar.guests.length > 0 || (!calendar.locked && role !== "viewer")) && (
            <section className="block" aria-labelledby="there-h">
              <h2 id="there-h">Invited in {calendar.name}</h2>
              {calendar.guests.length > 0 && (
                <ul className="linked">
                  {calendar.guests.map((g) => (
                    <li key={g.email} className="linked__plain">
                      <span>{g.name || g.email}</span>
                      <span className={`answer answer--${g.status}`}>{ANSWERS[g.status]}</span>
                    </li>
                  ))}
                </ul>
              )}
              {!calendar.locked && role !== "viewer" && (
                <details className="edit">
                  <summary>{calendar.guests.length ? "Change who's invited" : "Invite people"}</summary>
                  <ActionForm action={inviteThere.bind(null, e.id)} className="fields">
                    <label>
                      Addresses, one a line
                      <textarea name="guests" rows={3} defaultValue={calendar.guests.map((g) => g.email).join("\n")} />
                    </label>
                    <p className="note">{calendar.name} sends the invitations{calendar.repeats ? ". This is for this time only" : ""}.</p>
                    <button>Save</button>
                  </ActionForm>
                </details>
              )}
            </section>
          )}
          {guests.length > 0 && (
            <section className="block" aria-labelledby="guests-h">
              <h2 id="guests-h">Guests</h2>
              <ul className="linked">
                {guests.map((g) => (
                  <li key={g.email} className="linked__plain">
                    <span>{g.name || g.email}</span>
                    <span className={`answer answer--${g.status}`}>{ANSWERS[g.status]}</span>
                    {g.name && <span className="linked__detail">{g.email}</span>}
                    {g.problem && <span className="form-error">The last mail to them didn&apos;t go out: {g.problem}</span>}
                    {g.threadId && (
                      <Link href={`/mail/${g.threadId}`} aria-label={`Mail with ${g.name || g.email}`}>
                        Mail
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {role !== "viewer" && (
            <section className="block" aria-labelledby="again-h">
              <h2 id="again-h">Use it again</h2>
              <Link href={`/calendar/new?${new URLSearchParams({ from: e.id, ...(at ? { at } : {}) })}`} className="button">
                Duplicate
              </Link>
              <details className="edit">
                <summary>Save as a template</summary>
                <ActionForm action={saveTemplate.bind(null, e.id, at ?? undefined)} reset className="fields">
                  <label>
                    Name
                    <input name="name" required maxLength={60} defaultValue={e.title.slice(0, 60)} autoComplete="off" />
                  </label>
                  <p className="note">Everything but the day and any guests. Only you see it, when you make a new event.</p>
                  <button>Save template</button>
                </ActionForm>
              </details>
            </section>
          )}
          {isToday && <PlanButton about={`event:${main.id}`} on={onPlan} />}
          <Linked items={linked} />
          <Mute session={session} about={{ kind: "event", id: e.id }} />
          {!theirs && !calendar?.locked && (role === "admin" || (role === "editor" && e.createdBy === session.user.id && !locked)) && (
            <div className="stack">
              {calendar?.mine && calendar.repeats && (
                <ActionButton action={deleteEvery.bind(null, e.id, month)} className="quiet danger" confirm={`Delete every time of this event in ${calendar.name}, past ones too? Anyone invited may be told.`}>
                  Delete every time
                </ActionButton>
              )}
              {!series && remove("all", "Delete event", calendar ? `Delete this event here and in your ${calendar.name} Calendar?` : isPrivate ? "Delete this event?" : "Delete this event for everyone?")}
              {series && remove("this", "Delete this time", "Delete this one time for everyone? The others stay.")}
              {series && !own && remove("following", "Delete this and later times", "Delete this time and every later one, for everyone?")}
              {series && !own && remove("all", "Delete all times", "Delete every time of this event, past ones too, for everyone?")}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
