/**
 * Google Calendar and Microsoft Graph, as one small interface. Both give a
 * window of time with every repeating event spelled out, then only what changed.
 *
 * Nothing a provider answers is put in an error or a log.
 */
import { createHash } from "node:crypto";
import { convert } from "html-to-text";
import { LIMITS } from "../../model";
import { outsideText } from "../../text/index";
import type { Answer } from "../../calendar";
import { DAY, wallClock } from "../../time";
import type { EventFields, GuestStatus, OAuthProviderId, RemoteEvent } from "../db/schema";

export type RemoteItem = { id: string; event: RemoteEvent | null };
export interface Window {
  from: Date;
  to: Date;
}

export type ProblemKind =
  /** The access token isn't accepted. */
  | "refused"
  /** Signed in, but not allowed to do this. */
  | "denied"
  /** The event isn't there. */
  | "missing"
  /** The place to carry on from is too old: read everything again. */
  | "expired"
  /** It was changed there since we last looked. */
  | "changed"
  /** Too many requests, or the provider can't be reached. */
  | "away"
  /** This particular request makes no sense to it. */
  | "invalid";
export class CalendarProblem extends Error {
  override name = "CalendarProblem";
  constructor(
    readonly kind: ProblemKind,
    message: string,
    /** How long it asked us to wait. */
    readonly waitMs = 0,
  ) {
    super(message);
  }
}

/** Another calendar in someone's account. */
export interface OtherCalendar {
  id: string;
  title: string;
  readOnly: boolean;
}
/** A change to every time of a repeating event. */
export interface SeriesChange {
  title?: string | undefined;
  body?: string | undefined;
  location?: string | undefined;
  /** How much later on the clock it starts and ends, in milliseconds. */
  start?: number | undefined;
  end?: number | undefined;
}

export interface CalendarApi {
  /** Throws unless the calendar can be read. */
  check(token: string): Promise<void>;
  /** Adds an event. Doing it again with the same `key` gives the same event, never a second one. */
  create(token: string, key: string, event: EventFields): Promise<RemoteItem>;
  get(token: string, id: string): Promise<RemoteItem>;
  /** The event made with this key, or null. */
  find(token: string, key: string): Promise<RemoteItem | null>;
  /** With `etag`, only if it's still that version. */
  update(token: string, id: string, changes: Partial<EventFields>, etag?: string): Promise<RemoteItem>;
  remove(token: string, id: string): Promise<void>;
  /** Their calendars besides the main one. */
  others(token: string): Promise<OtherCalendar[]>;
  /** Answers someone else's invitation. The provider tells whoever sent it. */
  answer(token: string, id: string, status: Answer): Promise<void>;
  /** Invites these people and nobody else. The provider sends the invitations. */
  invite(token: string, id: string, emails: string[]): Promise<void>;
  changeSeries(token: string, id: string, change: SeriesChange): Promise<void>;
  /** Calls `each` with everything in the window, or with what changed since `cursor`. Returns the next cursor. */
  changes(token: string, cursor: string | null, window: Window, each: (items: RemoteItem[]) => Promise<void>): Promise<string>;
}

const TIMEOUT = 30_000;
const MOST_GUESTS = 100;
const MAX_WAIT = 60 * 60_000;
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);

const clean = (s: string) => outsideText(s.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "�").replace(/\r\n?/g, "\n").replaceAll("\u00a0", " ")).trim();
const oneLine = (s: string) => clean(s).replace(/\s+/g, " ");
const fromHtml = (s: string) => convert(s.slice(0, 500_000), { wordwrap: false, limits: { maxDepth: 100 }, selectors: [{ selector: "img", format: "skip" }, { selector: "a", options: { hideLinkHrefIfSameAsText: true } }] });
const webUrl = (s: string) => (/^https:\/\//.test(s) ? s : null);

/** Null for an event with no usable time. */
function shape(e: { title: string; body: string; location: string; start: number; end: number; allDay: boolean; locked: boolean; keepBody: boolean; free: boolean; answer?: GuestStatus | undefined; guests: { email: string; name: string; status: GuestStatus }[]; series: string; url: string; etag?: string }): RemoteEvent | null {
  if (!Number.isFinite(e.start) || !Number.isFinite(e.end)) return null;
  const body = clean(e.body);
  const day = (n: number) => Math.round(n / DAY) * DAY;
  const start = e.allDay ? day(e.start) : e.start;
  // Some calendars allow events that take no time. Here everything ends after it starts.
  const end = Math.max(e.allDay ? day(e.end) : e.end, start + (e.allDay ? DAY : 60_000));
  return {
    title: oneLine(e.title).slice(0, LIMITS.title).trim() || "(No title)",
    body: body.slice(0, LIMITS.body).trim(),
    location: oneLine(e.location).slice(0, LIMITS.title).trim(),
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(end).toISOString(),
    allDay: e.allDay,
    locked: e.locked,
    keepBody: e.keepBody || body.length > LIMITS.body,
    free: e.free,
    ...(e.answer ? { answer: e.answer } : {}),
    ...(e.guests.length ? { guests: e.guests.filter((g) => g.email).slice(0, MOST_GUESTS).map((g) => ({ ...g, email: g.email.toLowerCase(), name: oneLine(g.name).slice(0, LIMITS.title) })) } : {}),
    ...(e.series ? { series: e.series } : {}),
    url: webUrl(e.url),
    ...(e.etag ? { etag: e.etag } : {}),
  };
}

const TOO_MANY = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]);

function caller(name: string, send: typeof fetch, headers: Record<string, string>) {
  return async function call(token: string, method: string, url: string, body?: Json, extra: Record<string, string> = {}): Promise<Json> {
    let res: Response;
    let answer: Json = {};
    try {
      res = await send(url, {
        method,
        headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...headers, ...extra, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT),
      });
      const text = await res.text();
      if (text) answer = obj(JSON.parse(text));
    } catch {
      throw new CalendarProblem("away", `Couldn't reach ${name}. It will be tried again.`);
    }
    if (res.ok) return answer;
    const error = obj(answer.error);
    const code = str(error.code);
    const reasons = list(error.errors).map((e) => str(e.reason));
    const seconds = Number(res.headers.get("retry-after"));
    const wait = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_WAIT) : 0;
    if (res.status === 401) throw new CalendarProblem("refused", `${name} didn't accept the sign-in.`);
    if (res.status === 429 || res.status >= 500 || (res.status === 403 && reasons.some((r) => TOO_MANY.has(r)))) throw new CalendarProblem("away", `${name} is busy. It will be tried again.`, wait);
    if (res.status === 410 || /^(syncStateNotFound|resyncRequired|syncStateInvalid)$/i.test(code)) throw new CalendarProblem("expired", `${name} asks to start again.`);
    if (res.status === 404) throw new CalendarProblem("missing", `${name} doesn't have that event any more.`);
    if (res.status === 412) throw new CalendarProblem("changed", `${name} has a newer version of that event. It will be tried again.`);
    if (res.status === 403) throw new CalendarProblem("denied", `${name} doesn't allow this.`);
    throw new CalendarProblem("invalid", `${name} didn't accept the change.`);
  };
}
/** An event that's been deleted answers 410 at Google, which for a list means something else. */
const gone = (e: unknown) => e instanceof CalendarProblem && (e.kind === "missing" || e.kind === "expired");
const missing = (e: unknown): never => {
  throw gone(e) ? new CalendarProblem("missing", (e as Error).message) : e;
};

/** What a clock shows, as if it were UTC, with no zone: `2027-03-01T10:00:00`. */
const wall = (ms: number) => new Date(ms).toISOString().slice(0, 19);

function google(send: typeof fetch, calendar: string): CalendarApi {
  const call = caller("Google", send, {});
  const root = "https://www.googleapis.com/calendar/v3";
  const base = `${root}/calendars/${encodeURIComponent(calendar || "primary")}/events`;
  const ANSWERED: Record<string, GuestStatus> = { needsAction: "asked", accepted: "accepted", tentative: "tentative", declined: "declined" };
  const at = (id: string) => `${base}/${encodeURIComponent(id)}`;
  // Google lets us choose the ID, from a to v and 0 to 9, so asking twice can't make two.
  const idOf = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 40);
  const time = (iso: string, allDay: boolean) => (allDay ? { date: iso.slice(0, 10), dateTime: null, timeZone: null } : { dateTime: iso, date: null });

  function read(e: Json): RemoteItem | null {
    const id = str(e.id);
    // Where someone works from, and birthdays, aren't events anyone goes to.
    if (!id || ["workingLocation", "birthday"].includes(str(e.eventType))) return null;
    if (e.status === "cancelled") return { id, event: null };
    const [start, end, organiser] = [obj(e.start), obj(e.end), obj(e.organizer)];
    const allDay = !!start.date;
    const description = str(e.description);
    const invited = list(e.attendees).filter((a) => a.resource !== true);
    const self = invited.find((a) => a.self === true);
    return {
      id,
      event: shape({
        title: str(e.summary),
        body: /<[a-z][^>]*>/i.test(description) ? fromHtml(description.replace(/\n/g, "<br>")) : description,
        location: str(e.location),
        start: Date.parse(str(start.date) || str(start.dateTime)),
        end: Date.parse(str(end.date) || str(end.dateTime)),
        allDay,
        locked: e.locked === true || ["focusTime", "outOfOffice", "fromGmail"].includes(str(e.eventType)) || (e.organizer !== undefined && organiser.self !== true && e.guestsCanModify !== true),
        keepBody: false,
        free: e.transparency === "transparent" || self?.responseStatus === "declined",
        answer: organiser.self === true ? undefined : self && (ANSWERED[str(self.responseStatus)] ?? "asked"),
        guests: invited.filter((a) => a.self !== true).map((a) => ({ email: str(a.email), name: str(a.displayName), status: ANSWERED[str(a.responseStatus)] ?? "asked" })),
        series: str(e.recurringEventId),
        url: str(e.htmlLink),
        etag: str(e.etag),
      }),
    };
  }
  const write = (c: Pick<SeriesChange, "title" | "body" | "location"> & Partial<Omit<EventFields, "title" | "body" | "location">>): Json => ({
    ...(c.title === undefined ? {} : { summary: c.title }),
    ...(c.body === undefined ? {} : { description: c.body }),
    ...(c.location === undefined ? {} : { location: c.location }),
    ...(c.startsAt === undefined ? {} : { start: time(c.startsAt, !!c.allDay), end: time(c.endsAt!, !!c.allDay) }),
  });
  const must = (e: Json) => read(e) ?? { id: str(e.id), event: null };

  return {
    check: async (token) => void (await call(token, "GET", `${base}?maxResults=1`)),
    async create(token, key, event) {
      try {
        return must(await call(token, "POST", base, { id: idOf(key), ...write(event) }));
      } catch (e) {
        // It's there from last time, when we didn't hear back.
        const before = e instanceof CalendarProblem && e.kind === "invalid" ? await this.find(token, key) : null;
        if (before) return before;
        throw e;
      }
    },
    async find(token, key) {
      try {
        return must(await call(token, "GET", at(idOf(key))));
      } catch (e) {
        if (gone(e)) return null;
        throw e;
      }
    },
    // Guests of a meeting hear about it from Google, as they would if it was changed there.
    get: async (token, id) => must(await call(token, "GET", at(id)).catch(missing)),
    update: async (token, id, changes, etag) => must(await call(token, "PATCH", `${at(id)}?sendUpdates=all`, write(changes), etag ? { "If-Match": etag } : {}).catch(missing)),
    remove: async (token, id) => void (await call(token, "DELETE", `${at(id)}?sendUpdates=all`).catch(missing)),
    async others(token) {
      const out: OtherCalendar[] = [];
      let page = "";
      do {
        const got = await call(token, "GET", `${root}/users/me/calendarList?${new URLSearchParams({ maxResults: "250", minAccessRole: "reader", ...(page ? { pageToken: page } : {}) })}`);
        for (const c of list(got.items)) if (str(c.id) && c.primary !== true && c.deleted !== true) out.push({ id: str(c.id), title: oneLine(str(c.summaryOverride) || str(c.summary)).slice(0, LIMITS.title) || "Calendar", readOnly: !["owner", "writer"].includes(str(c.accessRole)) });
        page = str(got.nextPageToken);
      } while (page);
      return out;
    },
    async answer(token, id, status) {
      const e = await call(token, "GET", at(id)).catch(missing);
      const attendees = list(e.attendees);
      if (!attendees.some((a) => a.self === true)) throw new CalendarProblem("invalid", "Google doesn't have an invitation for you to this event.");
      // The list is replaced whole, so everyone else goes back as they were.
      await call(token, "PATCH", `${at(id)}?sendUpdates=all`, { attendees: attendees.map((a) => (a.self === true ? { ...a, responseStatus: status } : a)) }, e.etag ? { "If-Match": str(e.etag) } : {}).catch(missing);
    },
    async invite(token, id, emails) {
      const e = await call(token, "GET", at(id)).catch(missing);
      const had = list(e.attendees);
      const keep = had.filter((a) => a.self === true || a.resource === true || emails.includes(str(a.email).toLowerCase()));
      const added = emails.filter((m) => !had.some((a) => str(a.email).toLowerCase() === m)).map((email) => ({ email }));
      await call(token, "PATCH", `${at(id)}?sendUpdates=all`, { attendees: [...keep, ...added] }, e.etag ? { "If-Match": str(e.etag) } : {}).catch(missing);
    },
    async changeSeries(token, id, c) {
      const e = await call(token, "GET", at(id)).catch(missing);
      const moved = (v: unknown, by: number) => {
        const { dateTime, timeZone } = obj(v);
        const zone = str(timeZone) || "UTC";
        return { dateTime: wall(wallClock(Date.parse(str(dateTime)), zone) + by), timeZone: zone };
      };
      await call(token, "PATCH", `${at(id)}?sendUpdates=all`, { ...write(c), ...(c.start || c.end ? { start: moved(e.start, c.start ?? 0), end: moved(e.end, c.end ?? 0) } : {}) }, e.etag ? { "If-Match": str(e.etag) } : {}).catch(missing);
    },
    async changes(token, cursor, window, each) {
      // What's asked has to stay the same from one time to the next, apart from the window.
      const query = { singleEvents: "true", maxResults: "250", ...(cursor ? { syncToken: cursor } : { timeMin: window.from.toISOString(), timeMax: window.to.toISOString() }) };
      let page = "";
      for (;;) {
        const got = await call(token, "GET", `${base}?${new URLSearchParams({ ...query, ...(page ? { pageToken: page } : {}) })}`);
        await each(list(got.items).flatMap((e) => read(e) ?? []));
        page = str(got.nextPageToken);
        if (!page) {
          if (!got.nextSyncToken) throw new CalendarProblem("away", "Google's answer was cut short. It will be tried again.");
          return str(got.nextSyncToken);
        }
      }
    },
  };
}

function microsoft(send: typeof fetch, calendar: string): CalendarApi {
  const PREFER = 'IdType="ImmutableId", outlook.timezone="UTC"';
  const call = caller("Microsoft", send, { Prefer: PREFER });
  const root = "https://graph.microsoft.com/v1.0/me";
  /** Where one calendar's events are. Any event can be reached by its ID without it. */
  const base = calendar ? `${root}/calendars/${encodeURIComponent(calendar)}` : root;
  const at = (id: string) => `${root}/events/${encodeURIComponent(id)}`;
  const ANSWERED: Record<string, GuestStatus> = { none: "asked", notResponded: "asked", accepted: "accepted", tentativelyAccepted: "tentative", declined: "declined" };
  /** Marks events made here, so one can be found again if we didn't hear back. */
  const MARK = "String {5b1f9d5e-3c0a-4b52-9e57-6d2b7a40c8f1} Name DocketEvent";
  const idOf = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 40);
  const time = (iso: string) => ({ dateTime: iso.replace(/Z$/, ""), timeZone: "UTC" });
  const when = (v: unknown) => Date.parse(`${str(obj(v).dateTime).replace(/(\.\d{3})\d*$/, "$1").replace(/Z$/, "")}Z`);

  function read(e: Json): RemoteItem | null {
    const id = str(e.id);
    if (!id || e.type === "seriesMaster") return null;
    if (e["@removed"] || e.isCancelled === true) return { id, event: null };
    const body = obj(e.body);
    return {
      id,
      event: shape({
        title: str(e.subject),
        body: str(body.contentType).toLowerCase() === "html" ? fromHtml(str(body.content)) : str(body.content),
        location: str(obj(e.location).displayName),
        start: when(e.start),
        end: when(e.end),
        allDay: e.isAllDay === true,
        locked: e.isOrganizer === false,
        // The link to join lives in the details, and goes if they're replaced.
        keepBody: e.isOnlineMeeting === true,
        free: ["free", "workingElsewhere"].includes(str(e.showAs)) || obj(e.responseStatus).response === "declined",
        answer: e.isOrganizer === false ? (ANSWERED[str(obj(e.responseStatus).response)] ?? "asked") : undefined,
        guests: list(e.attendees).filter((a) => a.type !== "resource").map((a) => ({ email: str(obj(a.emailAddress).address), name: str(obj(a.emailAddress).name), status: ANSWERED[str(obj(a.status).response)] ?? "asked" })),
        series: str(e.seriesMasterId),
        url: str(e.webLink),
      }),
    };
  }
  const write = (c: Pick<SeriesChange, "title" | "body" | "location"> & Partial<Omit<EventFields, "title" | "body" | "location">>): Json => ({
    ...(c.title === undefined ? {} : { subject: c.title }),
    ...(c.body === undefined ? {} : { body: { contentType: "text", content: c.body } }),
    ...(c.location === undefined ? {} : { location: { displayName: c.location } }),
    ...(c.startsAt === undefined ? {} : { start: time(c.startsAt), end: time(c.endsAt!), isAllDay: !!c.allDay }),
  });
  const must = (e: Json) => read(e) ?? { id: str(e.id), event: null };
  /** A link to the next page is followed with the person's token, so it has to be Microsoft's. */
  const link = (v: unknown) => {
    const url = str(v);
    if (!url.startsWith("https://graph.microsoft.com/")) throw new CalendarProblem("away", "Microsoft's answer didn't make sense. It will be tried again.");
    return url;
  };

  return {
    check: async (token) => void (await call(token, "GET", `${base}/events?$top=1&$select=id`)),
    async create(token, key, event) {
      const before = await this.find(token, key);
      if (before) return before;
      return must(await call(token, "POST", `${base}/events`, { ...write(event), transactionId: idOf(key), singleValueExtendedProperties: [{ id: MARK, value: idOf(key) }] }));
    },
    async find(token, key) {
      const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${MARK}' and ep/value eq '${idOf(key)}')`;
      const [e] = list((await call(token, "GET", `${base}/events?$filter=${encodeURIComponent(filter)}`)).value);
      return e ? must(e) : null;
    },
    get: async (token, id) => must(await call(token, "GET", at(id)).catch(missing)),
    update: async (token, id, changes) => must(await call(token, "PATCH", at(id), write(changes)).catch(missing)),
    remove: async (token, id) => void (await call(token, "DELETE", at(id)).catch(missing)),
    async others(token) {
      const out: OtherCalendar[] = [];
      let url = `${root}/calendars?$top=100`;
      for (;;) {
        const got = await call(token, "GET", url);
        for (const c of list(got.value)) if (str(c.id) && c.isDefaultCalendar !== true) out.push({ id: str(c.id), title: oneLine(str(c.name)).slice(0, LIMITS.title) || "Calendar", readOnly: c.canEdit === false });
        if (!got["@odata.nextLink"]) return out;
        url = link(got["@odata.nextLink"]);
      }
    },
    answer: async (token, id, status) => void (await call(token, "POST", `${at(id)}/${{ accepted: "accept", tentative: "tentativelyAccept", declined: "decline" }[status]}`, { sendResponse: true }).catch(missing)),
    async invite(token, id, emails) {
      const had = list((await call(token, "GET", at(id)).catch(missing)).attendees);
      const address = (a: Json) => str(obj(a.emailAddress).address).toLowerCase();
      const added = emails.filter((m) => !had.some((a) => address(a) === m)).map((m) => ({ emailAddress: { address: m }, type: "required" }));
      await call(token, "PATCH", at(id), { attendees: [...had.filter((a) => a.type === "resource" || emails.includes(address(a))), ...added] }).catch(missing);
    },
    async changeSeries(token, id, c) {
      let times: Json = {};
      if (c.start || c.end) {
        // Read again by the clock it's kept in, so it stays right when clocks change. Microsoft has its own names for zones.
        const zone = str((await call(token, "GET", at(id)).catch(missing)).originalStartTimeZone).replace(/["\r\n]/g, "") || "UTC";
        const e = await call(token, "GET", at(id), undefined, { Prefer: `IdType="ImmutableId", outlook.timezone="${zone}"` }).catch(missing);
        times = { start: { dateTime: wall(when(e.start) + (c.start ?? 0)), timeZone: zone }, end: { dateTime: wall(when(e.end) + (c.end ?? 0)), timeZone: zone } };
      }
      await call(token, "PATCH", at(id), { ...write(c), ...times }).catch(missing);
    },
    async changes(token, cursor, window, each) {
      let url = cursor ? link(cursor) : `${base}/calendarView/delta?${new URLSearchParams({ startDateTime: window.from.toISOString(), endDateTime: window.to.toISOString() })}`;
      // Times of a repeating event can come with only what sets them apart. The rest is on the event they repeat.
      const series = new Map<string, Json>();
      const whole = async (e: Json): Promise<Json> => {
        const id = str(e.seriesMasterId);
        if (e.subject !== undefined || e["@removed"] || !id) return e;
        if (!series.has(id)) series.set(id, await call(token, "GET", at(id)).catch((x: unknown) => (gone(x) ? {} : Promise.reject(x))));
        const { subject, body, location, isAllDay, isOrganizer, isOnlineMeeting, webLink, isCancelled, showAs, responseStatus, attendees } = series.get(id)!;
        return { subject, body, location, isAllDay, isOrganizer, isOnlineMeeting, webLink, isCancelled, showAs, responseStatus, attendees, ...e };
      };
      for (;;) {
        const got = await call(token, "GET", url, undefined, { Prefer: `${PREFER}, odata.maxpagesize=100` });
        const items = list(got.value);
        for (const e of items) if (e.type === "seriesMaster") series.set(str(e.id), e);
        const ready: RemoteItem[] = [];
        for (const e of items) {
          const item = read(await whole(e));
          if (item) ready.push(item);
        }
        await each(ready);
        if (!got["@odata.nextLink"]) return link(got["@odata.deltaLink"]);
        url = link(got["@odata.nextLink"]);
      }
    },
  };
}

/** `calendar` is what the provider calls it, or empty for the account's main one. */
export const calendarApi = (id: OAuthProviderId, send: typeof fetch = fetch, calendar = ""): CalendarApi => (id === "google" ? google(send, calendar) : microsoft(send, calendar));
