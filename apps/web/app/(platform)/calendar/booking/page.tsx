import { BOOKING_LIMITS, BOOKING_MODES, OFFICE_HOURS, showHours, showSpecial, type SpecialHours } from "@platform/team/booking";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { SettingsFrame } from "@/components/settings-frame";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { fullDate, timeOnly } from "@/lib/dates";
import { leavePage, missedBooking, removePage, saveHours, setPageOpen, stopHours } from "./actions";
import { CopyTimes } from "./copy-times";
import { PageForm } from "./form";

export const metadata: Metadata = { title: "Booking pages" };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const EXAMPLE = { "2027-05-04": [[600, 720]], "2027-05-05": [] } satisfies SpecialHours;

export default async function BookingSettings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const past = (await searchParams).past !== undefined;
  const [pages, mine, bookable, boxes, here, booked] = await Promise.all([orNotFound(team().bookings.pages(session)), team().bookings.availability(session), team().bookings.bookable(session), team().mail.mailboxes(session), timeZone(), team().bookings.booked(session, past)]);
  const clock = await hourClock();
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const sending = boxes.filter((b) => b.transport === "imap").map((b) => ({ id: b.id, address: b.address }));
  const members = auth().listWorkspaceMembers(session.workspaceId).map((m) => ({ id: m.user.id, name: m.user.name }));
  const tz = mine?.tz ?? here;
  const hours = mine?.hours ?? OFFICE_HOURS;
  return (
    <SettingsFrame current="/calendar/booking">
      <p className="crumb">
        <Link href="/calendar" data-hotkey="u">
          Calendar
        </Link>
      </p>
      <h1 id="booking">Booking pages</h1>
      <p>People outside choose a free time without an account. They see which times are free, and never what&apos;s in anyone&apos;s calendar.</p>

      {pages.length > 0 && (
        <ul className="rows">
          {pages.map((p) => (
            <li key={p.id} className="row booking">
              <span className="row__main">
                <span className="row__line">
                  <strong>{p.title}</strong> · <a href={`/book/${p.slug}`} target="_blank">/book/{p.slug}</a>
                </span>
                <span className="row__sub">
                  {p.isOpen ? "Open" : "Closed"} · {p.durations.join(", ")} minutes · {p.mode === "one" ? p.ownerName : `${BOOKING_MODES[p.mode].replace("me", p.ownerName).replace("us together", "them").toLowerCase()}: ${p.hostNames.join(", ")}`}
                </span>
                {p.isOpen && p.problem && <span className="form-error">Nobody can book yet. {p.problem}</span>}
                {p.canChange && (
                  <details className="edit">
                    <summary>Change</summary>
                    <PageForm key={JSON.stringify(p)} page={p} me={session.user.id} people={members.filter((m) => bookable.includes(m.id) || p.hosts.includes(m.id))} boxes={sending} tz={tz} />
                  </details>
                )}
              </span>
              {canEdit && (p.canChange || (role === "admin" && p.isOpen)) && (
                <ActionButton action={setPageOpen.bind(null, p.id, !p.isOpen)} className="quiet" aria-label={`${p.isOpen ? "Close" : "Open"} ${p.title}`}>
                  {p.isOpen ? "Close" : "Open"}
                </ActionButton>
              )}
              {!p.canChange && p.hosts.includes(session.user.id) && (
                <ActionButton action={leavePage.bind(null, p.id)} className="quiet" aria-label={`Take me off ${p.title}`}>
                  Take me off
                </ActionButton>
              )}
              {canEdit && (p.canChange || role === "admin") && (
                <ActionButton action={removePage.bind(null, p.id)} className="quiet danger" confirm={`Delete “${p.title}”? What's been booked stays in the calendar.`} aria-label={`Delete ${p.title}`}>
                  Delete
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      )}

      <section aria-labelledby="booked-h">
        <h2 id="booked-h">Your bookings</h2>
        <nav aria-label="Which bookings" className="tabs">
          <Link href="/calendar/booking" aria-current={past ? undefined : "page"}>
            Coming up
          </Link>
          <Link href="/calendar/booking?past" aria-current={past ? "page" : undefined}>
            Past
          </Link>
        </nav>
        {booked.length === 0 && <p className="note">{past ? "Nothing yet." : "Nobody has booked a time that's still to come."}</p>}
        <ul className="rows">
          {booked.map((b) => (
            <li key={b.id} className="row booking" data-row>
              <span className="row__main">
                <span className="row__line">
                  <Link href={`/calendar/${b.id}`}>
                    <strong>{b.name || b.email}</strong>
                  </Link>{" "}
                  · {fullDate(b.startsAt, here, clock)} to {timeOnly(b.endsAt, here, clock)}
                </span>
                <span className="row__sub">
                  {[b.cancelled && "Cancelled", b.missed && "Didn't come", b.page ?? "A page that's been deleted", b.name && b.email, b.with.length > 1 && `with ${b.with.join(", ")}`].filter(Boolean).join(" · ")}
                </span>
                {[...b.answers.filter((a) => a.answer).map((a) => `${a.question} ${a.answer}`), ...(b.note ? [b.note] : [])].map((x, i) => (
                  <span key={i} className="booked">
                    {x}
                  </span>
                ))}
              </span>
              {canEdit && !b.cancelled && b.startsAt.getTime() < Date.now() && (
                <ActionButton action={missedBooking.bind(null, b.id, !b.missed)} className="quiet" aria-label={`${b.missed ? "They did come" : "They didn't come"}: ${b.name || b.email}`}>
                  {b.missed ? "They did come" : "They didn't come"}
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      </section>

      {canEdit && (
        <>
          <section aria-labelledby="copy-h">
            <h2 id="copy-h">Say when you&apos;re free</h2>
            <p className="note">Your free times in the next 7 days, as text for a message.</p>
            <CopyTimes />
          </section>
          <section aria-labelledby="hours-h">
            <h2 id="hours-h">Your hours</h2>
            <p className="note">
              {mine ? "You can be booked in these hours, when nothing is in your calendar here or in one you've connected." : "Nobody can book you until you save these."} Colleagues can put you on their pages too, and you can take yourself off. An all-day event takes the whole day.
            </p>
            <ActionForm action={saveHours} className="fields" key={mine?.updatedAt.toISOString() ?? "new"}>
              <input type="hidden" name="tz" value={tz} />
              <div className="fields__row">
                {DAYS.map((d, i) => (
                  <label key={d}>
                    {d}
                    <input name={`day${i}`} defaultValue={showHours(hours[i]!, clock)} placeholder="Not free" autoComplete="off" />
                  </label>
                ))}
              </div>
              <p className="note">
                Like {showHours([[540, 750], [810, 1020]], clock)}, in {tz.replaceAll("_", " ")} time.
                {mine && mine.tz !== here && ` You're in ${here.replaceAll("_", " ")} time now: clear your hours and save them again to use that.`}
              </p>
              <div className="fields__row">
                <label>
                  Minutes free before
                  <input name="before" type="number" min={0} max={BOOKING_LIMITS.buffer} required defaultValue={mine?.bufferBefore ?? 0} />
                </label>
                <label>
                  Minutes free after
                  <input name="after" type="number" min={0} max={BOOKING_LIMITS.buffer} required defaultValue={mine?.bufferAfter ?? 15} />
                </label>
                <label>
                  Notice, in hours
                  <input name="notice" type="number" min={0} max={BOOKING_LIMITS.noticeHours} required defaultValue={mine?.noticeHours ?? 24} />
                </label>
              </div>
              <label>
                Days that are different
                <textarea name="special" rows={3} defaultValue={showSpecial(mine?.special ?? {}, clock)} placeholder={showSpecial(EXAMPLE, clock)} aria-describedby="special-note" />
              </label>
              <p className="note" id="special-note">
                One day a line, such as {showSpecial({ "2027-05-04": EXAMPLE["2027-05-04"] }, clock)}, or 2027-05-05 off. They take the place of that weekday&apos;s hours.
              </p>
              <button>Save your hours</button>
            </ActionForm>
            {mine && (
              <p className="under">
                <ActionButton action={stopHours} className="quiet danger" confirm="Clear your hours? Nobody can book you on any page until you save them again.">
                  Clear your hours
                </ActionButton>
              </p>
            )}
          </section>
          <section aria-labelledby="new-h">
            <h2 id="new-h">New page</h2>
            {sending.length ? (
              <PageForm key={pages.length} me={session.user.id} people={members.filter((m) => bookable.includes(m.id) || m.id === session.user.id)} boxes={sending} tz={tz} />
            ) : (
              <p>
                Invitations go out from a mail account. <Link href="/mail/settings">Connect one</Link> first.
              </p>
            )}
          </section>
        </>
      )}
    </SettingsFrame>
  );
}
