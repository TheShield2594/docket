import { hourClock } from "@/lib/time";
import { pageOfTimeline, TIMELINE_KINDS, type TimelineKind } from "@platform/team/timeline";
import { kindLabel } from "@platform/team/model";
import type { Around } from "@platform/team/server";
import { brief, dayLabel, dayOf, fullDate } from "@/lib/dates";
import Link from "./link";

/** Things shown at first, and the most there can be. */
const STEP = 20;
const MOST = 500;
export interface Asked {
  show: TimelineKind | undefined;
  most: number;
}
/** What a page's address asks for. `mail` is how it used to say how much. */
export function timelineAsked(params: Record<string, string | undefined>): Asked {
  const show = params.show && Object.hasOwn(TIMELINE_KINDS, params.show) ? (params.show as TimelineKind) : params.mail ? "thread" : undefined;
  return { show, most: Math.min(MOST, Math.max(STEP, Math.floor(Number(params.n ?? params.mail)) || STEP)) };
}

/** Everything that has happened with a contact or company that whoever's looking can see, newest first. */
export async function Timeline({ around, asked: { show, most }, tz, href, none }: { around: Around; asked: Asked; tz: string; href: string; /** Said when there's nothing at all. */ none: string }) {
  const clock = await hourClock();
  const { items, more, counts } = pageOfTimeline(around.timeline, show, most);
  const kinds = (Object.keys(TIMELINE_KINDS) as TimelineKind[]).filter((k) => counts[k] || k === show);
  const at = (kind?: TimelineKind, n?: number) => `${href}?${new URLSearchParams({ ...(kind && { show: kind }), ...(n && { n: String(n) }) })}`;
  const older = more || (around.more && (!show || show === "thread"));
  return (
    <section aria-labelledby="timeline-h">
      <h2 id="timeline-h">Timeline</h2>
      <p className="note">{around.lastContact ? <>Last contacted <time dateTime={around.lastContact.toISOString()}>{fullDate(around.lastContact, tz, clock)}</time></> : "No mail or meetings with them yet that you can see."}</p>
      {kinds.length > 1 && (
        <nav aria-label="What to show" className="tabs tabs--small">
          <Link href={at()} scroll={false} aria-current={show ? undefined : "page"}>
            Everything
          </Link>
          {kinds.map((k) => (
            <Link key={k} href={at(k)} scroll={false} aria-current={show === k ? "page" : undefined}>
              {TIMELINE_KINDS[k]}{" "}
              <span className="count">
                {counts[k] ?? 0}
                {k === "thread" && around.more && "+"}
              </span>
            </Link>
          ))}
        </nav>
      )}
      {items.length === 0 ? (
        <p className="note">{show ? "Nothing of this kind that you can see." : none}</p>
      ) : (
        <ul className="rows">
          {items.map((i) => {
            const inside = (
              <>
                <span className="row__line">
                  <span className={i.done ? "is-done" : undefined}>{i.title}</span>
                </span>
                {i.detail && <span className="row__sub">{i.detail}</span>}
              </>
            );
            return (
              <li key={i.href} className="row" data-row>
                <span className="kind">{kindLabel(i.what ?? i.kind)}</span>
                {i.download ? (
                  <a href={i.href} download className="row__main">
                    {inside}
                  </a>
                ) : (
                  <Link href={i.href} className="row__main">
                    {inside}
                  </Link>
                )}
                <time dateTime={i.at.toISOString()} title={i.allDay ? undefined : fullDate(i.at, tz, clock)}>
                  {i.allDay ? dayLabel(dayOf(i.at, "UTC")) : brief(i.at, tz, clock)}
                </time>
              </li>
            );
          })}
        </ul>
      )}
      {older && most < MOST && (
        <p>
          <Link href={at(show, Math.min(MOST, most + STEP * 2))} scroll={false}>
            Show older
          </Link>
        </p>
      )}
    </section>
  );
}
