/**
 * Invitations as other calendars read them: iCalendar (RFC 5545) carried by mail
 * (RFC 5546 and 6047). Writes requests and cancellations, and reads answers.
 */
import { stamp } from "../repeat";
import { DAY, fromWallClock, offsetAt, wallClock } from "../time";
import type { GuestStatus } from "./db/schema";

export type IcsMethod = "REQUEST" | "CANCEL";
export interface IcsEvent {
  title: string;
  body: string;
  location: string;
  startsAt: Date;
  endsAt: Date;
  rule?: string | null | undefined;
  exdates?: Date[] | undefined;
  /** One time of a repeating event: when it was going to start. */
  slot?: Date | undefined;
  status: GuestStatus;
}
export interface IcsInvitation {
  method: IcsMethod;
  uid: string;
  sequence: number;
  tz: string;
  /** Written in local time with its zone. One-off events are plain UTC. */
  repeating: boolean;
  organiser: { name: string; address: string };
  guest: { name: string; address: string };
  now: Date;
  /** The whole event first, then any times that differ. */
  events: IcsEvent[];
}

const PARTSTAT: Record<GuestStatus, string> = { asked: "NEEDS-ACTION", accepted: "ACCEPTED", tentative: "TENTATIVE", declined: "DECLINED" };
const text = (s: string) => s.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/[,;]/g, "\\$&").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
/** Quoted, because a comma or colon would end it; quotes and control characters aren't allowed at all. */
const param = (s: string) => `"${s.replace(/["\x00-\x1f\x7f]/g, "")}"`;
const local = (wall: number) => stamp(new Date(wall)).slice(0, -1);
const offset = (ms: number) => {
  const s = Math.abs(ms) / 1000;
  const two = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${ms < 0 ? "-" : "+"}${two(s / 3600)}${two((s / 60) % 60)}${s % 60 ? two(s % 60) : ""}`;
};

/** Lines are at most 75 bytes; longer ones continue after a line break and a space. */
function fold(line: string): string {
  const out: string[] = [];
  let part = "";
  let size = 0;
  for (const c of line) {
    const n = Buffer.byteLength(c);
    if (size + n > 74) {
      out.push(part);
      part = "";
      size = 0;
    }
    part += c;
    size += n;
  }
  return [...out, part].join("\r\n ");
}

interface Change {
  at: number;
  from: number;
  to: number;
}
function changes(tz: string, start: number, end: number): Change[] {
  const out: Change[] = [];
  let from = offsetAt(start, tz);
  for (let t = start; t < end; t += 14 * DAY) {
    let [lo, hi] = [t, t + 14 * DAY];
    const to = offsetAt(hi, tz);
    if (to === from) continue;
    while (hi - lo > 1000) {
      const mid = Math.floor((lo + hi) / 2000) * 1000;
      if (offsetAt(mid, tz) === from) lo = mid;
      else hi = mid;
    }
    out.push({ at: hi, from, to });
    from = to;
  }
  return out;
}

/** `BYMONTH=3;BYDAY=-1SU` when every one of these falls so, otherwise null. */
function yearly(list: Change[]): string | null {
  const days = list.map((c) => new Date(c.at + c.from));
  const [d] = days as [Date];
  const nth = (x: Date) => Math.ceil(x.getUTCDate() / 7);
  const last = (x: Date) => new Date(x.getTime() + 7 * DAY).getUTCMonth() !== x.getUTCMonth();
  const same = <T>(f: (x: Date) => T) => days.every((x) => f(x) === f(d));
  if (list.length < 8 || !same((x) => x.getUTCMonth()) || !same((x) => x.getUTCDay()) || !same((x) => x.getTime() % DAY) || !same((x) => x.getUTCFullYear() - days.indexOf(x))) return null;
  const which = days.every(last) ? -1 : same(nth) ? nth(d) : null;
  return which === null ? null : `FREQ=YEARLY;BYMONTH=${d.getUTCMonth() + 1};BYDAY=${which}${["SU", "MO", "TU", "WE", "TH", "FR", "SA"][d.getUTCDay()]}`;
}

/** What the zone's clocks do from a year before `start` until `end`. */
function zone(tz: string, start: Date, end: Date): string[] {
  const from = start.getTime() - 366 * DAY;
  const until = Math.max(end.getTime() + DAY, from);
  // Ten years show whether the changes follow a yearly pattern.
  const seen = changes(tz, from, Math.max(until, from + 3660 * DAY));
  const part = (c: Change, rule?: string) => {
    const name = c.to > c.from ? "DAYLIGHT" : "STANDARD";
    return [`BEGIN:${name}`, `DTSTART:${local(c.at + c.from)}`, `TZOFFSETFROM:${offset(c.from)}`, `TZOFFSETTO:${offset(c.to)}`, ...(rule ? [`RRULE:${rule}`] : []), `END:${name}`];
  };
  const forward = seen.filter((c) => c.to > c.from);
  const back = seen.filter((c) => c.to < c.from);
  const rules = forward.length && back.length ? ([yearly(forward), yearly(back)] as const) : ([null, null] as const);
  const base = offsetAt(from, tz);
  const body = rules[0] && rules[1] ? [...part(forward[0]!, rules[0]), ...part(back[0]!, rules[1])] : [...part({ at: from, from: base, to: base }), ...seen.filter((c) => c.at < until).flatMap((c) => part(c))];
  return ["BEGIN:VTIMEZONE", `TZID:${tz}`, ...body, "END:VTIMEZONE"];
}

export function writeInvitation(i: IcsInvitation): string {
  const zoned = i.repeating && i.tz !== "UTC";
  const time = (name: string, d: Date) => (zoned ? `${name};TZID=${i.tz}:${local(wallClock(d.getTime(), i.tz))}` : `${name}:${stamp(d)}`);
  const all = i.events.flatMap((e) => [e.startsAt.getTime(), e.endsAt.getTime()]);
  const until = /UNTIL=(\d{4})/.exec(i.events[0]!.rule ?? "")?.[1];
  const end = Math.max(...all, until ? Date.UTC(Number(until) + 1, 0) : 0, i.events[0]!.rule && !until ? Math.min(...all) + 3660 * DAY : 0);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Docket//Calendar//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${i.method}`,
    ...(zoned ? zone(i.tz, new Date(Math.min(...all)), new Date(end)) : []),
    ...i.events.flatMap((e) => [
      "BEGIN:VEVENT",
      `UID:${i.uid}`,
      `SEQUENCE:${i.sequence}`,
      `DTSTAMP:${stamp(i.now)}`,
      ...(e.slot ? [time("RECURRENCE-ID", e.slot)] : []),
      time("DTSTART", e.startsAt),
      time("DTEND", e.endsAt),
      ...(e.rule ? [`RRULE:${e.rule}`] : []),
      ...(e.exdates ?? []).map((d) => time("EXDATE", d)),
      `SUMMARY:${text(e.title)}`,
      ...(e.location ? [`LOCATION:${text(e.location)}`] : []),
      ...(e.body ? [`DESCRIPTION:${text(e.body)}`] : []),
      `STATUS:${i.method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`,
      "TRANSP:OPAQUE",
      `ORGANIZER;CN=${param(i.organiser.name || i.organiser.address)}:mailto:${i.organiser.address}`,
      `ATTENDEE;CN=${param(i.guest.name || i.guest.address)};CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=${PARTSTAT[e.status]};RSVP=TRUE:mailto:${i.guest.address}`,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

export interface IcsAnswer {
  uid: string;
  sequence: number;
  /** Lowercase address of who answered. */
  attendee: string;
  status: Exclude<GuestStatus, "asked">;
  /** When they answered, by their calendar's clock. */
  at: Date | null;
  /** For one time of a repeating event. `tz` is what to use when their zone's name means nothing here. */
  slot: ((tz: string) => Date) | null;
}

const NAME = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):(.*)$/s;

function when(value: string, tzid: string | undefined, tz: string): Date {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z?))?$/.exec(value.trim());
  if (!m) return new Date(NaN);
  const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  if (m[7]) return new Date(wall);
  try {
    return new Date(fromWallClock(wall, tzid || tz));
  } catch {
    // Outlook's names, such as "Romance Standard Time". It was our event, so our zone.
    return new Date(fromWallClock(wall, tz));
  }
}

/** The answers in a file someone's calendar sent back. Empty for anything else. */
export function readAnswers(file: string): IcsAnswer[] {
  if (file.length > 500_000) return [];
  const lines = file.replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const out: IcsAnswer[] = [];
  const stack: string[] = [];
  // Compared part by part: joining the names would copy them for every line, and a stranger picks how long they are.
  const inCalendar = () => stack.length === 1 && stack[0] === "VCALENDAR";
  const inEvent = () => stack.length === 2 && stack[0] === "VCALENDAR" && stack[1] === "VEVENT";
  let method = "";
  let event: { name: string; params: Record<string, string>; value: string }[] = [];
  for (const line of lines) {
    const m = NAME.exec(line);
    if (!m) continue;
    const name = m[1]!.toUpperCase();
    const value = m[3]!;
    const params = Object.fromEntries([...m[2]!.matchAll(/;([A-Za-z0-9-]+)=("[^"]*"|[^;]*)/g)].map((x) => [x[1]!.toUpperCase(), x[2]!.replace(/^"|"$/g, "")]));
    if (name === "BEGIN") {
      // Real files go three or four deep.
      if (stack.push(value.trim().toUpperCase()) > 10) return [];
      if (inEvent()) event = [];
    } else if (name === "END") {
      if (inEvent()) {
        const get = (n: string) => event.find((p) => p.name === n);
        const slot = get("RECURRENCE-ID");
        const stamped = get("DTSTAMP") && when(get("DTSTAMP")!.value, undefined, "UTC");
        const uid = get("UID")?.value.trim();
        const sequence = Number(get("SEQUENCE")?.value) || 0;
        for (const a of event.filter((p) => p.name === "ATTENDEE")) {
          const status = (Object.keys(PARTSTAT) as GuestStatus[]).find((k) => PARTSTAT[k] === a.params.PARTSTAT?.toUpperCase());
          if (uid && status && status !== "asked") out.push({ uid, sequence, attendee: a.value.trim().replace(/^mailto:/i, "").toLowerCase(), status, at: stamped && !Number.isNaN(stamped.getTime()) ? stamped : null, slot: slot ? (tz) => when(slot.value, slot.params.TZID, tz) : null });
        }
      }
      stack.pop();
    } else if (inCalendar()) {
      if (name === "METHOD") method = value.trim().toUpperCase();
    } else if (inEvent()) event.push({ name, params, value });
  }
  return method === "REPLY" ? out.slice(0, 50) : [];
}
