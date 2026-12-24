import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mentionToken } from "../src/text";
import { oauthFromEnv } from "../src/server";
import { DAY } from "../src/time";
import { setup, type Setup } from "./helpers";

/** One event in the stand-in calendar, whichever provider it's pretending to be. */
interface Entry {
  id: string;
  key?: string;
  title: string;
  body: string;
  location: string;
  start: string;
  end: string;
  allDay: boolean;
  deleted: boolean;
  /** Goes up with every change, so "what changed since" can be answered. */
  seq: number;
  extra: Record<string, unknown>;
  /** Which calendar of the account it's in. Empty for the main one. */
  cal: string;
}
const site = {
  entries: new Map<string, Entry>(),
  seq: 0,
  n: 0,
  address: "maria@cal.test",
  access: "",
  withdrawn: false,
  /** Whether they let us see their list of calendars. */
  listed: true,
  calls: [] as { method: string; url: URL; body: Record<string, any> }[],
  /** Answers the next matching request differently. "lost" does as asked, but the answer never arrives. */
  next: [] as { method: string; answer: "lost" | Response | (() => unknown) }[],
};
const touch = (e: Entry, c: Partial<Entry> = {}) => Object.assign(e, c, { seq: ++site.seq });
function put(c: Partial<Entry> & { title: string; start: string }): Entry {
  const e: Entry = { id: `ext${++site.n}`, body: "", location: "", end: new Date(Date.parse(c.start) + 3_600_000).toISOString(), allDay: false, deleted: false, seq: 0, extra: {}, cal: "", ...c };
  site.entries.set(e.id, e);
  return touch(e);
}
const fail = (status: number, error: object = {}, headers = {}) => Response.json({ error }, { status, headers });

const lists = [{ id: "team@group.test", name: "Team" }, { id: "holidays@group.test", name: "Holidays" }];
const google = {
  show: (e: Entry) => (e.deleted ? { id: e.id, status: "cancelled" } : { id: e.id, etag: `"${e.seq}"`, status: "confirmed", summary: e.title, description: e.body, location: e.location, htmlLink: `https://www.google.com/calendar/event?eid=${e.id}`, organizer: { self: true }, start: e.allDay ? { date: e.start.slice(0, 10) } : { dateTime: e.start }, end: e.allDay ? { date: e.end.slice(0, 10) } : { dateTime: e.end }, ...e.extra }),
  read: (b: any, e?: Entry): Partial<Entry> => ({
    ...("summary" in b ? { title: b.summary } : {}),
    ...("description" in b ? { body: b.description } : {}),
    ...("location" in b ? { location: b.location } : {}),
    ...(b.start ? { allDay: !!b.start.date, start: b.start.date ? `${b.start.date}T00:00:00.000Z` : b.start.dateTime, end: b.end.date ? `${b.end.date}T00:00:00.000Z` : b.end.dateTime } : {}),
    ...(b.attendees ? { extra: { ...e?.extra, attendees: b.attendees } } : {}),
  }),
  answer(method: string, url: URL, body: any, match?: string | null): Response {
    if (url.pathname.endsWith("/calendarList")) return site.listed ? Response.json({ items: [{ id: site.address, primary: true, accessRole: "owner" }, ...lists.map((l, i) => ({ id: l.id, summary: l.name, accessRole: i ? "reader" : "owner" }))] }) : fail(403, { errors: [{ reason: "insufficientPermissions" }] });
    const id = url.pathname.split("/events")[1]?.slice(1);
    const q = url.searchParams;
    const cal = decodeURIComponent(/calendars\/([^/]+)\//.exec(url.pathname)![1]!).replace("primary", "");
    if (!id && method === "POST") {
      if (site.entries.has(body.id)) return fail(409, { errors: [{ reason: "duplicate" }] });
      return Response.json(this.show(put({ title: "", start: "2000-01-01T00:00:00Z", ...this.read(body), id: body.id, cal })));
    }
    if (!id) {
      if (q.get("syncToken") && q.get("timeMin")) return fail(400);
      const [since, page] = [Number(q.get("syncToken") ?? -1), Number(q.get("pageToken") ?? 0)];
      const all = [...site.entries.values()].filter((e) => e.cal === cal && !e.extra.recurrence && e.seq > since && (since >= 0 || (!e.deleted && e.end > q.get("timeMin")! && e.start < q.get("timeMax")!)));
      // Two to a page, so there's more than one.
      const more = all.length > page + 2;
      return Response.json({ items: all.slice(page, page + 2).map((e) => this.show(e)), ...(more ? { nextPageToken: String(page + 2) } : { nextSyncToken: String(site.seq) }) });
    }
    const e = site.entries.get(id);
    if (!e) return fail(404);
    if (method === "GET") return Response.json(this.show(e));
    if (e.deleted) return fail(410);
    if (method === "DELETE") return touch(e, { deleted: true }), new Response(null, { status: 204 });
    if (match && match !== `"${e.seq}"`) return fail(412);
    return Response.json(this.show(touch(e, this.read(body, e))));
  },
};
const plain = (iso: string) => ({ dateTime: iso.replace("Z", "0000"), timeZone: "UTC" });
const microsoft = {
  show: (e: Entry) => (e.deleted ? { id: e.id, "@removed": { reason: "deleted" } } : { id: e.id, type: "singleInstance", subject: e.title, body: { contentType: "html", content: `<html><body><div>${e.body.replaceAll("\n", "<br>")}</div></body></html>` }, location: { displayName: e.location }, isAllDay: e.allDay, isOrganizer: true, webLink: `https://outlook.live.com/${e.id}`, start: plain(e.start), end: plain(e.end), ...e.extra }),
  read: (b: any, e?: Entry): Partial<Entry> => ({
    ...("subject" in b ? { title: b.subject } : {}),
    ...(b.body ? { body: b.body.content } : {}),
    ...(b.location ? { location: b.location.displayName } : {}),
    ...(b.start ? { allDay: !!b.isAllDay, start: `${b.start.dateTime}Z`, end: `${b.end.dateTime}Z` } : {}),
    ...(b.attendees ? { extra: { ...e?.extra, attendees: b.attendees } } : {}),
  }),
  answer(method: string, url: URL, body: any): Response {
    const q = url.searchParams;
    if (url.pathname.endsWith("/me/calendars")) return Response.json({ value: [{ id: "main", isDefaultCalendar: true, canEdit: true }, ...lists.map((l, i) => ({ id: l.id, name: l.name, canEdit: !i }))] });
    const cal = decodeURIComponent(/me\/calendars\/([^/]+)\//.exec(url.pathname)?.[1] ?? "");
    if (url.pathname.endsWith("/calendarView/delta")) {
      const since = Number(q.get("$deltatoken") ?? -1);
      const page = Number(q.get("$skiptoken") ?? 0);
      const all = [...site.entries.values()].filter((e) => e.cal === cal && !e.extra.recurrence && e.seq > since && (since >= 0 || !e.deleted));
      const at = (x: object) => `${url.origin}${url.pathname}?${new URLSearchParams(x as Record<string, string>)}`;
      return Response.json({ value: all.slice(page, page + 2).map((e) => this.show(e)), ...(all.length > page + 2 ? { "@odata.nextLink": at({ $skiptoken: String(page + 2), $deltatoken: String(since) }) } : { "@odata.deltaLink": at({ $deltatoken: String(site.seq) }) }) });
    }
    const [id, verb] = (url.pathname.split("/events")[1]?.slice(1) ?? "").split("/");
    if (id && verb) {
      const said = { accept: "accepted", tentativelyAccept: "tentativelyAccepted", decline: "declined" }[verb];
      touch(site.entries.get(id)!, { extra: { ...site.entries.get(id)!.extra, responseStatus: { response: said } } });
      return new Response(null, { status: 202 });
    }
    if (!id && method === "POST") {
      const key = body.singleValueExtendedProperties[0].value;
      return Response.json(this.show(put({ title: "", start: "2000-01-01T00:00:00Z", ...this.read(body), key, cal })));
    }
    if (!id) {
      const key = /ep\/value eq '(\w+)'/.exec(q.get("$filter") ?? "")?.[1];
      return Response.json({ value: [...site.entries.values()].filter((e) => key && e.key === key && !e.deleted).map((e) => this.show(e)) });
    }
    const e = site.entries.get(id);
    if (!e || e.deleted) return fail(404, { code: "ErrorItemNotFound" });
    if (method === "GET") return Response.json(this.show(e));
    if (method === "DELETE") return touch(e, { deleted: true }), new Response(null, { status: 204 });
    return Response.json(this.show(touch(e, this.read(body, e))));
  },
};

const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
const send: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (init!.body instanceof URLSearchParams) {
    if (site.withdrawn) return Response.json({ error: "invalid_grant" }, { status: 400 });
    site.access = `access-${++site.n}`;
    return Response.json({ access_token: site.access, refresh_token: `refresh-${site.n}`, expires_in: 3600, id_token: jwt({ aud: init!.body.get("client_id"), email: site.address, preferred_username: site.address }) });
  }
  const method = init!.method!;
  const body = init!.body ? JSON.parse(String(init!.body)) : {};
  if (new Headers(init!.headers).get("authorization") !== `Bearer ${site.access}`) return fail(401);
  site.calls.push({ method, url, body });
  const i = site.next.findIndex((x) => x.method === method);
  const odd = i < 0 ? undefined : site.next.splice(i, 1)[0]!.answer;
  if (typeof odd === "function") await odd();
  else if (odd && odd !== "lost") return odd;
  const answer = (url.host === "graph.microsoft.com" ? microsoft : google).answer(method, url, body, new Headers(init!.headers).get("if-match"));
  if (odd === "lost") throw new TypeError("fetch failed");
  return answer;
};

const h = (await setup(undefined, undefined, { redirectUri: "https://team.test/api/calendar/oauth/callback", clients: { google: { clientId: "g-id" }, microsoft: { clientId: "m-id" } }, fetch: send })) as Setup;
const soon = (days: number, hour = 10) => new Date(Math.floor(Date.now() / DAY) * DAY + days * DAY + hour * 3_600_000).toISOString();

it("offers calendars only where they're asked for", () => {
  const env = { MAIL_GOOGLE_CLIENT_ID: "x", APP_URL: "https://team.test" };
  expect(oauthFromEnv(env, "calendar")).toBeUndefined();
  expect(oauthFromEnv({ ...env, CALENDAR_PROVIDERS: "google" }, "calendar")).toMatchObject({ redirectUri: "https://team.test/api/calendar/oauth/callback" });
  expect(() => oauthFromEnv({ ...env, CALENDAR_PROVIDERS: "google,microsoft" }, "calendar")).toThrow("microsoft");
});

describe.skipIf(!h).each(["google", "microsoft"] as const)("a connected %s calendar", (provider) => {
  const { team, maria, james, lena, pool } = h ?? ({} as Setup);
  const [from, to] = [new Date(Date.now() - 40 * DAY), new Date(Date.now() + 400 * DAY)];
  const seen = async (s = maria) => (await team.events.between(s, from, to)).filter((e) => e.calendarId);
  const named = async (title: string, s = maria) => (await seen(s)).find((e) => e.title === title);
  const remote = (title: string) => [...site.entries.values()].filter((e) => !e.deleted && e.title === title);
  const sync = () => team.calendars.sync(maria);
  const status = async () => (await team.calendars.list(maria))[0]!;
  const connect = async (input: { provider: string } | { calendarId: string } = { provider }) => {
    const { url, ticket } = await team.calendars.startSignIn(maria, input);
    return team.calendars.finishSignIn(maria, ticket, { state: new URL(url).searchParams.get("state"), code: "c" });
  };
  /** Everything about an event, as the edit form sends it back. */
  const change = async (id: string, c: object) => {
    const { event: e } = await team.events.get(maria, id);
    await team.events.update(maria, id, { title: e.title, body: e.body, location: e.location, startsAt: e.startsAt, endsAt: e.endsAt, attendees: e.attendees, ...c });
  };
  let id = "";

  beforeAll(async () => {
    site.entries.clear();
    site.address = "maria@cal.test";
    id = await connect();
  });
  beforeEach(() => {
    site.next = [];
    site.withdrawn = false;
  });
  afterAll(async () => {
    for (const c of await team.calendars.list(maria)) await team.calendars.disconnect(maria, c.id);
    if (provider === "microsoft") await h.drop();
  });

  it("asks only for the calendar, and keeps tokens encrypted", async () => {
    const { url } = await team.calendars.startSignIn(maria, { provider });
    const scope = new URL(url).searchParams.get("scope")!;
    expect(scope).toMatch(provider === "google" ? /auth\/calendar\.events https:\/\/www\.googleapis\.com\/auth\/calendar\.calendarlist\.readonly$/ : /Calendars\.ReadWrite$/);
    expect(scope).not.toMatch(/mail\.google|IMAP|SMTP/);
    expect(JSON.stringify((await pool.query("select * from team_calendars")).rows)).not.toMatch(/refresh-\d|access-\d/);
    await expect(connect()).rejects.toThrow("already connected");
    await expect(team.calendars.startSignIn(lena, { provider })).rejects.toThrow();
  });

  it("brings events in, and doesn't bring them in twice", async () => {
    for (let i = 0; i < 5; i++) put({ title: `Old ${i}`, start: soon(i) });
    put({ title: "Dentist", start: soon(2), body: "Bring card", location: "High St" });
    put({ title: "Holiday", start: soon(5, 0), end: soon(7, 0), allDay: true });
    await sync();
    await sync();
    expect((await seen()).length).toBe(7);
    expect(await named("Dentist")).toMatchObject({ body: "Bring card", location: "High St", attendees: [maria.user.id], ownerId: maria.user.id, startsAt: new Date(soon(2)) });
    expect(await named("Holiday")).toMatchObject({ allDay: true, endsAt: new Date(soon(7, 0)) });
    expect(await status()).toMatchObject({ lastError: null, signedOut: false });
    expect((await status()).lastSyncAt).not.toBeNull();
  });

  it("leaves time open for what's shown as free, or declined", async () => {
    const [free, declined, going] =
      provider === "google"
        ? [{ transparency: "transparent" }, { attendees: [{ self: true, responseStatus: "declined" }] }, { attendees: [{ self: true, responseStatus: "accepted" }, { responseStatus: "declined" }] }]
        : [{ showAs: "free" }, { showAs: "tentative", responseStatus: { response: "declined" } }, { showAs: "busy", responseStatus: { response: "accepted" } }];
    const all = [put({ title: "Reminder", start: soon(20, 9), extra: free }), put({ title: "Not for me", start: soon(20, 10), extra: declined }), put({ title: "Going", start: soon(20, 11), extra: going })];
    await sync();
    const box = await team.mail.addMailbox(maria, { name: "Work", address: `${provider}@firm.test`, shared: false, server: { user: "u", password: "p", imap: { host: "mail.firm.test", port: 993, secure: true }, smtp: { host: "mail.firm.test", port: 465, secure: true } } });
    await team.bookings.setAvailability(maria, { tz: "UTC", hours: Array.from({ length: 7 }, () => [[540, 780]] as [number, number][]), bufferBefore: 0, bufferAfter: 0, noticeHours: 0 });
    const page = await team.bookings.savePage(maria, null, { title: "Call", slug: `free-${provider}`, mode: "one", durations: [60], daysAhead: 60, tz: "UTC", mailboxId: box });
    const open = async () => (await team.bookings.openTimes(page.slug, { minutes: 60, from: soon(20).slice(0, 10), days: 1 })).map((d) => d.toISOString().slice(11, 16));
    expect(await open()).toEqual(["09:00", "09:30", "10:00", "12:00"]);
    touch(all[0]!, { extra: {} });
    await sync();
    expect(await open()).toEqual(["10:00", "12:00"]);
    for (const e of all) touch(e, { deleted: true });
    await team.bookings.removePage(maria, page.id);
    await sync();
  });

  it("answers an invitation, and invites people, at the provider", async () => {
    const theirs = put({
      title: "Their meeting",
      start: soon(9),
      extra:
        provider === "google"
          ? { organizer: { self: false }, attendees: [{ email: "boss@firm.test", responseStatus: "accepted" }, { email: site.address, self: true, responseStatus: "needsAction" }] }
          : { isOrganizer: false, responseStatus: { response: "notResponded" }, attendees: [{ type: "required", emailAddress: { address: "Boss@firm.test", name: "Boss" }, status: { response: "accepted" } }] },
    });
    await sync();
    const e = (await named("Their meeting"))!;
    expect(e.answer).toBe("asked");
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ answer: "asked", guests: [{ email: "boss@firm.test", status: "accepted" }] });
    await expect(team.calendars.answer(james, e.id, "accepted")).rejects.toThrow("isn't in one of your");
    await team.calendars.answer(maria, e.id, "declined");
    expect((await named("Their meeting"))!.answer).toBe("declined");
    if (provider === "google") expect(theirs.extra.attendees).toEqual([{ email: "boss@firm.test", responseStatus: "accepted" }, { email: site.address, self: true, responseStatus: "declined" }]);
    await team.calendars.answer(maria, e.id, "accepted");
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ answer: "accepted" });
    await expect(team.calendars.invite(maria, e.id, "x@y.test")).rejects.toThrow("Only whoever made");

    const mine = put({ title: "Mine", start: soon(9) });
    await sync();
    const m = (await named("Mine"))!;
    await expect(team.calendars.answer(maria, m.id, "accepted")).rejects.toThrow("Nobody else invited you");
    await team.calendars.invite(maria, m.id, "Bo <bo@out.test>\ncy@out.test");
    expect((await team.events.get(maria, m.id)).calendar!.guests.map((g) => g.email)).toEqual(["bo@out.test", "cy@out.test"]);
    await team.calendars.invite(maria, m.id, "cy@out.test, di@out.test");
    expect((await team.events.get(maria, m.id)).calendar!.guests.map((g) => g.email)).toEqual(["cy@out.test", "di@out.test"]);
    // Shared, colleagues don't see whom it's with.
    await change(m.id, { isPrivate: false });
    expect((await team.events.get(james, m.id)).calendar).toMatchObject({ guests: [], answer: null, repeats: false });
    for (const x of [theirs, mine]) touch(x, { deleted: true });
    await sync();
  });

  it("changes every time of what repeats there", async () => {
    const series = provider === "google" ? "recurringEventId" : "seriesMasterId";
    const [start, end] = [soon(10, 9), soon(10, 10)];
    const master = put({ id: `series-${provider}`, title: "Weekly", start, end, extra: { recurrence: ["RRULE:FREQ=WEEKLY"], ...(provider === "microsoft" ? { originalStartTimeZone: "UTC" } : {}) } });
    const one = put({ title: "Weekly", start: soon(17, 9), end: soon(17, 10), extra: { [series]: master.id } });
    await sync();
    const e = (await named("Weekly"))!;
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ repeats: true });
    const input = { title: "Weekly 2", body: "", location: "Room 9", startsAt: new Date(soon(17, 11)), endsAt: new Date(soon(17, 12)), tz: "UTC" };
    await expect(team.calendars.changeSeries(maria, e.id, { ...input, startsAt: new Date(soon(18, 9)), endsAt: new Date(soon(18, 10)) })).rejects.toThrow("not to another day");
    await team.calendars.changeSeries(maria, e.id, input);
    expect(master).toMatchObject({ title: "Weekly 2", location: "Room 9" });
    expect(new Date(master.start).toISOString()).toBe(soon(10, 11));
    expect(new Date(master.end).toISOString()).toBe(soon(10, 12));
    await team.calendars.removeSeries(maria, e.id);
    expect(master.deleted).toBe(true);
    touch(one, { deleted: true });
    await sync();
  });

  it("brings in the account's other calendars, each with its own colour and whether it takes time", async () => {
    if (provider === "google") {
      site.listed = false;
      await expect(team.calendars.others(maria, id)).rejects.toThrow("Connect again");
      site.listed = true;
    }
    expect(await team.calendars.others(maria, id)).toEqual([{ id: "team@group.test", title: "Team", readOnly: false }, { id: "holidays@group.test", title: "Holidays", readOnly: true }]);
    await expect(team.calendars.others(james, id)).rejects.toThrow("isn't connected");
    const [shared, holidays] = [await team.calendars.add(maria, id, "team@group.test"), await team.calendars.add(maria, id, "holidays@group.test")];
    await expect(team.calendars.add(maria, id, "team@group.test")).rejects.toThrow("here already");
    put({ title: "Team day", start: soon(11), cal: "team@group.test" });
    put({ title: "Bank holiday", start: soon(11, 0), end: soon(12, 0), allDay: true, cal: "holidays@group.test" });
    await sync();
    expect((await team.events.get(maria, (await named("Bank holiday"))!.id)).calendar).toMatchObject({ locked: true });
    expect((await team.calendars.list(maria)).map((c) => [c.title, c.busy, c.readOnly])).toEqual([["", true, false], ["Team", true, false], ["Holidays", false, true]]);
    const taken = async () => (await team.bookings.teamTimes(maria, { people: [maria.user.id], minutes: 60, from: soon(11).slice(0, 10), days: 1, tz: "UTC" })).people[0]!.busy.length;
    expect(await taken()).toBe(1);

    // What's made here goes to the calendar that was chosen.
    const made = await team.events.create(maria, { title: "For the team", startsAt: new Date(soon(12)), endsAt: new Date(soon(12, 11)), calendarId: shared });
    await expect(team.events.create(maria, { title: "x", startsAt: new Date(soon(12)), endsAt: new Date(soon(12, 11)), calendarId: holidays })).rejects.toThrow("can't be added");
    await sync();
    expect(remote("For the team")[0]).toMatchObject({ cal: "team@group.test" });
    await team.events.remove(maria, made.id);

    await team.calendars.setUp(maria, shared, { colour: "blue", shown: true, busy: false, takesBookings: false });
    expect((await named("Team day"))!.colour).toBe("blue");
    expect(await taken()).toBe(0);
    await team.calendars.setUp(maria, shared, { colour: "blue", shown: false, busy: true, takesBookings: false });
    expect(await named("Team day")).toBeUndefined();
    expect(await taken()).toBe(1);
    await expect(team.calendars.setUp(maria, shared, { colour: "puce", shown: true, busy: true, takesBookings: false })).rejects.toThrow("colours");
    await expect(team.calendars.setUp(james, shared, { colour: "blue", shown: true, busy: true, takesBookings: false })).rejects.toThrow("isn't connected");
    await expect(team.calendars.setUp(maria, holidays, { colour: "grey", shown: true, busy: false, takesBookings: true })).rejects.toThrow("can't change");
    await expect(team.calendars.startSignIn(maria, { calendarId: shared })).rejects.toThrow("isn't connected");
    await team.calendars.disconnect(maria, shared);
    await team.calendars.disconnect(maria, holidays);
    expect(remote("Team day")).toHaveLength(1);
    expect(await named("Bank holiday")).toBeUndefined();
    expect((await team.calendars.list(maria)).map((c) => c.id)).toEqual([id]);
  });

  it("copies bookings to the calendar chosen for them, one way", async () => {
    const at = (port: number) => ({ host: "mail.firm.test", port, secure: true });
    const box = await team.mail.addMailbox(maria, { name: "Work", address: `${provider}-copies@firm.test`, shared: false, server: { user: "u", password: "p", imap: at(993), smtp: at(465) } });
    await team.bookings.setAvailability(maria, { tz: "UTC", hours: Array.from({ length: 7 }, () => [[540, 1020]] as [number, number][]), bufferBefore: 0, bufferAfter: 0, noticeHours: 0 });
    const slug = `copies-${provider}`;
    const page = await team.bookings.savePage(maria, null, { title: "Chat", slug, mode: "one", durations: [60], daysAhead: 60, tz: "UTC", mailboxId: box });
    await team.calendars.setUp(maria, id, { colour: "grey", shown: true, busy: true, takesBookings: true });
    const book = (n: number) => team.bookings.book(slug, { minutes: 60, startsAt: new Date(soon(30, n)), name: "Ada", email: `ada${n}@out.test` });
    await book(9);
    await book(14);
    site.next.push({ method: "POST", answer: "lost" });
    await sync();
    await sync();
    await sync();
    const copies = () => remote("Chat: Ada").sort((a, b) => a.start.localeCompare(b.start));
    expect(copies().map((c) => new Date(c.start).toISOString())).toEqual([soon(30, 9), soon(30, 14)]);
    // They don't come back as events of their own.
    expect(await named("Chat: Ada")).toBeUndefined();
    const [first, second] = (await team.bookings.booked(maria)).filter((b) => b.page === "Chat");
    await team.events.move(maria, first!.id, { startsAt: new Date(soon(30, 11)), endsAt: new Date(soon(30, 12)) });
    // Deleted there, it stays deleted there, and stays booked here.
    touch(copies()[1]!, { deleted: true });
    await sync();
    await sync();
    expect(copies().map((c) => new Date(c.start).toISOString())).toEqual([soon(30, 11)]);
    expect((await team.events.get(maria, second!.id)).event.title).toBe("Chat: Ada");
    // Turned off and on again, they go and come back, though Google won't have the same name twice.
    const setUp = (takesBookings: boolean) => team.calendars.setUp(maria, id, { colour: "grey", shown: true, busy: true, takesBookings });
    await setUp(false);
    await sync();
    expect(copies()).toEqual([]);
    await setUp(true);
    await sync();
    expect(copies().map((c) => new Date(c.start).toISOString())).toContain(soon(30, 11));
    for (const c of copies()) if (new Date(c.start).toISOString() !== soon(30, 11)) touch(c, { deleted: true });
    await sync();
    // Refused, a copy that stays there doesn't come back as an event of its own.
    site.next.push({ method: "DELETE", answer: fail(403) });
    await team.events.remove(maria, first!.id);
    await sync();
    await sync();
    expect(copies()).toHaveLength(1);
    expect(await named("Chat: Ada")).toBeUndefined();
    touch(copies()[0]!, { deleted: true });
    await sync();
    await team.events.remove(maria, second!.id);
    await team.calendars.setUp(maria, id, { colour: "grey", shown: true, busy: true, takesBookings: false });
    await sync();
    // Remembered only as gone, until they'd have been over, so they can't come back as events.
    expect((await pool.query("select distinct gone from team_event_copies")).rows).toEqual([{ gone: true }]);
    await pool.query("update team_event_copies set fields = jsonb_set(fields, '{endsAt}', '\"2020-01-01T00:00:00.000Z\"')");
    await sync();
    expect((await pool.query("select * from team_event_copies")).rows).toEqual([]);
    expect(await status()).toMatchObject({ lastError: null });
    await team.bookings.removePage(maria, page.id);
  });

  it("shows a change made on either side on the other", async () => {
    const theirs = remote("Dentist")[0]!;
    touch(theirs, { title: "Dentist (moved)", start: soon(3), end: soon(3, 11) });
    await sync();
    const e = (await named("Dentist (moved)"))!;
    expect(e.startsAt.toISOString()).toBe(soon(3));

    await change(e.id, { location: "Low St" });
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ waiting: true, mine: true });
    const calls = site.calls.length;
    // The worker sends it without waiting for the next check.
    await team.calendars.syncAll();
    expect(theirs).toMatchObject({ location: "Low St", title: "Dentist (moved)", body: "Bring card" });
    const patches = site.calls.slice(calls).filter((c) => c.method === "PATCH");
    expect(patches.map((p) => Object.keys(p.body))).toEqual([["location"]]);
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ waiting: false, problem: null });
    await sync();
    expect(site.calls.filter((c) => c.method === "PATCH").length).toBe(1 + site.calls.slice(0, calls).filter((c) => c.method === "PATCH").length);
  });

  it("merges changes to different things, and lets the calendar win for the same thing", async () => {
    const theirs = remote("Dentist (moved)")[0]!;
    const { id: e } = (await named("Dentist (moved)"))!;
    touch(theirs, { body: "Bring both cards", title: "Theirs" });
    await change(e, { location: "Hill St", title: "Ours" });
    await sync();
    expect(theirs).toMatchObject({ title: "Theirs", body: "Bring both cards", location: "Hill St" });
    expect((await team.events.get(maria, e)).event).toMatchObject({ title: "Theirs", body: "Bring both cards", location: "Hill St" });
  });

  it("adds an event made here once, even if the answer is lost", async () => {
    const input = { title: "Lunch", body: "Line one\n\n- two  things", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id };
    const made = await team.events.create(maria, input);
    expect(made).toMatchObject({ ownerId: maria.user.id });
    site.next.push({ method: "POST", answer: "lost" });
    await sync();
    expect((await status()).lastError).toContain("Couldn't reach");
    // In between, the calendar tells us about it as if it was new.
    await sync();
    await sync();
    expect(remote("Lunch").length).toBe(1);
    expect((await seen()).filter((e) => e.title === "Lunch").map((e) => e.id)).toEqual([made.id]);
    expect((await team.events.get(maria, made.id)).event.body).toBe(input.body);
    expect(await status()).toMatchObject({ lastError: null });
  });

  it("keeps a newer change when the answer to an earlier one was lost", async () => {
    const e = await team.events.create(maria, { title: "Draft A", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id });
    site.next.push({ method: "POST", answer: "lost" });
    await sync();
    await change(e.id, { title: "Draft B" });
    await sync();
    expect((await team.events.get(maria, e.id)).event.title).toBe("Draft B");
    expect(remote("Draft B").length).toBe(1);

    await change(e.id, { title: "Draft C", location: "Here" });
    site.next.push({ method: "PATCH", answer: "lost" });
    await sync();
    expect(remote("Draft C").length).toBe(1);
    await change(e.id, { title: "Draft D" });
    await sync();
    await sync();
    expect((await team.events.get(maria, e.id)).event).toMatchObject({ title: "Draft D", location: "Here" });
    expect(remote("Draft D")[0]).toMatchObject({ location: "Here" });
    await team.events.remove(maria, e.id);
    await sync();
  });

  if (provider === "google")
    it("doesn't overwrite a change made there while ours is on its way", async () => {
      const e = await team.events.create(maria, { title: "Race", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id });
      await sync();
      await change(e.id, { title: "Ours", location: "Here" });
      const theirs = remote("Race")[0]!;
      site.next.push({ method: "PATCH", answer: () => void touch(theirs, { title: "Race (theirs)" }) });
      await sync();
      expect(theirs).toMatchObject({ title: "Race (theirs)", location: "Here" });
      expect((await team.events.get(maria, e.id)).event).toMatchObject({ title: "Race (theirs)", location: "Here" });
      // The same words written there meanwhile aren't taken for the change that was refused.
      await change(e.id, { title: "Both" });
      site.next.push({
        method: "PATCH",
        answer: async () => {
          touch(theirs, { title: "Both" });
          await change(e.id, { title: "Newer" });
        },
      });
      await sync();
      expect(theirs.title).toBe("Both");
      expect((await team.events.get(maria, e.id)).event.title).toBe("Both");
      // Nor when it's refused twice in a row.
      await change(e.id, { title: "Twice" });
      site.next.push(
        { method: "PATCH", answer: () => void touch(theirs, { body: "x" }) },
        {
          method: "PATCH",
          answer: async () => {
            touch(theirs, { title: "Twice" });
            await change(e.id, { title: "Newest" });
          },
        },
      );
      await sync();
      await sync();
      expect(theirs.title).toBe("Twice");
      expect((await team.events.get(maria, e.id)).event.title).toBe("Twice");
      await team.events.remove(maria, e.id);
      await sync();
    });

  if (provider === "microsoft")
    it("takes in a change made there since the last check before sending ours", async () => {
      const e = await team.events.create(maria, { title: "Race", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id });
      await sync();
      await change(e.id, { title: "Ours", location: "Here" });
      const theirs = remote("Race")[0]!;
      site.next.push({ method: "GET", answer: () => {} }, { method: "GET", answer: () => void touch(theirs, { title: "Race (theirs)" }) });
      await sync();
      expect(theirs).toMatchObject({ title: "Race (theirs)", location: "Here" });
      expect((await team.events.get(maria, e.id)).event).toMatchObject({ title: "Race (theirs)", location: "Here" });
      await team.events.remove(maria, e.id);
      await sync();
    });

  it("still sends a newer change when an earlier one is refused", async () => {
    const e = await team.events.create(maria, { title: "First try", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id });
    site.next.push({ method: "POST", answer: fail(503) });
    await sync();
    await change(e.id, { title: "Second try" });
    site.next.push({ method: "POST", answer: fail(403, { code: "ErrorAccessDenied", errors: [{ reason: "forbidden" }] }) });
    await sync();
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ waiting: true });
    await sync();
    expect(remote("Second try").length).toBe(1);
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ waiting: false, problem: null });
    await team.events.remove(maria, e.id);
    await sync();
  });

  it("stops when another sync has taken over", async () => {
    await team.events.create(maria, { title: "Taken", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id });
    const taken = new Date(Date.now() + 60_000);
    site.next.push({ method: "POST", answer: () => pool.query("update team_calendars set held_until = $1", [taken]) });
    await sync();
    // What it heard back too late isn't written down.
    expect((await pool.query("select external_id from team_events where title = 'Taken'")).rows).toEqual([{ external_id: null }]);
    expect((await pool.query("select held_until from team_calendars")).rows[0].held_until).toEqual(taken);
    await pool.query("update team_calendars set held_until = null");
    await sync();
    const e = (await named("Taken"))!;
    await team.events.remove(maria, e.id);
    await sync();
    expect(remote("Taken")).toEqual([]);
  });

  it("deletes on either side", async () => {
    const lunch = (await named("Lunch"))!;
    await team.events.remove(maria, lunch.id);
    await sync();
    expect(remote("Lunch")).toEqual([]);
    touch(remote("Old 0")[0]!, { deleted: true });
    await sync();
    expect(await named("Old 0")).toBeUndefined();
    expect(await named("Lunch")).toBeUndefined();
    // Deleted before it was ever sent, and deleted on both sides at once.
    const brief = await team.events.create(maria, { title: "Brief", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id });
    await team.events.remove(maria, brief.id);
    const both = (await named("Old 1"))!;
    touch(remote("Old 1")[0]!, { deleted: true });
    await team.events.remove(maria, both.id);
    await sync();
    expect(await status()).toMatchObject({ lastError: null });
    expect((await pool.query("select * from team_calendar_deletions")).rows).toEqual([]);
    expect([...remote("Brief"), ...remote("Old 1")]).toEqual([]);
  });

  it("keeps personal events from everyone else, admins too, until they're shared", async () => {
    // The series test below has an admin looking at someone else's.
    const e = (await named("Theirs"))!;
    const note = await team.notes.create(maria, { title: `Plan ${provider}` });
    await change(e.id, { body: `See ${mentionToken({ label: "x", kind: "note", id: note.id })} ${mentionToken({ label: "James", kind: "user", id: james.user.id })}` });
    await sync();
    const inbox = JSON.stringify(await team.inbox.list(james));
    expect(inbox).not.toContain("Theirs");
    await expect(team.events.get(james, e.id)).rejects.toThrow("doesn't exist");
    await expect(team.events.update(james, e.id, { title: "x", startsAt: e.startsAt, endsAt: e.endsAt })).rejects.toThrow("doesn't exist");
    await expect(team.events.remove(james, e.id)).rejects.toThrow("doesn't exist");
    expect(await seen(james)).toEqual([]);
    expect(await team.search(james, "Theirs")).toEqual([]);
    expect(await team.linked(james, { kind: "note", id: note.id })).toEqual([]);
    expect((await team.linked(maria, { kind: "note", id: note.id })).map((x) => x.id)).toEqual([e.id]);
    expect(await team.calendars.list(james)).toEqual([]);
    await expect(team.calendars.disconnect(james, id)).rejects.toThrow("isn't connected");

    await change(e.id, { isPrivate: false, attendees: [maria.user.id, james.user.id] });
    expect((await team.events.get(james, e.id)).calendar).toMatchObject({ owner: maria.user.name, mine: false, address: null, url: null });
    expect((await team.events.get(james, e.id)).event).toMatchObject({ remote: null, syncError: null });
    expect(await named("Theirs", james)).toMatchObject({ remote: null });
    expect((await team.search(james, "Theirs")).length).toBe(1);
    await expect(team.events.update(james, e.id, { title: "x", startsAt: e.startsAt, endsAt: e.endsAt })).rejects.toThrow("someone else's calendar");
    // Staying shared is up to its owner, not the calendar.
    touch(remote("Theirs")[0]!, { start: soon(6), end: soon(6, 11) });
    await sync();
    expect((await named("Theirs", james))!.startsAt.toISOString()).toBe(soon(6));
    await change(e.id, { isPrivate: true });
    await expect(team.events.get(james, e.id)).rejects.toThrow("doesn't exist");
  });

  it("refuses what a connected calendar can't take", async () => {
    const e = (await named("Theirs"))!;
    await expect(change(e.id, { repeat: { freq: "daily", every: 1, count: 3 } })).rejects.toThrow("repeat");
    await expect(change(e.id, { guests: "a@b.test" })).rejects.toThrow("Guests");
    const theirs = provider === "google" ? { organizer: { self: false } } : { isOrganizer: false };
    put({ title: "Someone's meeting", start: soon(8), extra: theirs });
    await sync();
    const m = (await named("Someone's meeting"))!;
    expect((await team.events.get(maria, m.id)).calendar).toMatchObject({ locked: true });
    await expect(change(m.id, { title: "x" })).rejects.toThrow("only be changed in the calendar");
    await expect(team.events.remove(maria, m.id)).rejects.toThrow("only be deleted");
    await pool.query("update team_calendars set workspace_id = 'wsp_other'");
    await expect(team.events.create(maria, { title: "x", startsAt: new Date(soon(1)), endsAt: new Date(soon(2)), calendarId: id })).rejects.toThrow("isn't connected");
    await pool.query("update team_calendars set workspace_id = $1", [maria.workspaceId]);
    await change(m.id, { isPrivate: false });
    expect(await named("Someone's meeting", james)).toBeDefined();
    if (provider === "microsoft") {
      put({ title: "Online", start: soon(8), body: "Join here", extra: { isOnlineMeeting: true } });
      await sync();
      const o = (await named("Online"))!;
      await expect(change(o.id, { body: "x" })).rejects.toThrow("details");
      await change(o.id, { title: "Online 2" });
      await sync();
      expect(remote("Online 2").length).toBe(1);
    }
  });

  it("says when a change isn't accepted, and carries on", async () => {
    const e = (await named("Old 2"))!;
    await change(e.id, { title: "Old 2b" });
    site.next.push({ method: "PATCH", answer: fail(403, { code: "ErrorAccessDenied", errors: [{ reason: "forbidden" }] }) });
    await sync();
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ waiting: false, problem: expect.stringContaining("doesn't allow") });
    expect(await status()).toMatchObject({ lastError: null });
    await change(e.id, { title: "Old 2c" });
    await sync();
    expect(remote("Old 2c").length).toBe(1);
    expect((await team.events.get(maria, e.id)).calendar).toMatchObject({ problem: null });
  });

  it("waits as long as it's asked to", async () => {
    site.next.push({ method: "GET", answer: provider === "google" ? fail(403, { errors: [{ reason: "rateLimitExceeded" }] }, { "retry-after": "600" }) : fail(429, {}, { "retry-after": "600" }) });
    await sync();
    expect((await status()).lastError).toContain("busy");
    const [{ next_sync_at: next }] = (await pool.query("select next_sync_at from team_calendars")).rows;
    expect(next.getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    const calls = site.calls.length;
    await team.calendars.syncAll();
    expect(site.calls.length).toBe(calls);
    await sync();
    expect((await status()).lastError).toBeNull();
  });

  it("reads everything again when its place is lost, without losing or doubling anything", async () => {
    const before = (await seen()).map((e) => e.id).sort();
    const goneId = (await named("Old 3"))!.id;
    // Gone without a trace, as nobody can say what was deleted any more.
    site.entries.delete(remote("Old 3")[0]!.id);
    site.next.push({ method: "GET", answer: fail(410, { code: "syncStateNotFound" }) });
    await sync();
    expect((await seen()).map((e) => e.id).sort()).toEqual(before.filter((x) => x !== goneId));
    expect(await status()).toMatchObject({ lastError: null });
  });

  it("syncs one at a time", async () => {
    await team.events.create(maria, { title: "Once", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id });
    await Promise.all([sync(), sync(), team.calendars.syncAll()]);
    await sync();
    expect(remote("Once").length).toBe(1);
  });

  it("changes an all-day event by whole days", async () => {
    const e = (await named("Holiday"))!;
    await expect(change(e.id, { endsAt: new Date(soon(8, 5)) })).rejects.toThrow("midnight");
    await change(e.id, { endsAt: new Date(soon(8, 0)), tz: "America/New_York" });
    await sync();
    expect(remote("Holiday")[0]).toMatchObject({ allDay: true, start: soon(5, 0), end: soon(8, 0) });
  });

  it("says when it's signed out, and carries on once it's connected again", async () => {
    await pool.query("update team_calendars set access_expires_at = now()");
    site.withdrawn = true;
    await sync();
    expect(await status()).toMatchObject({ signedOut: true, lastError: expect.stringContaining("Connect it again") });
    site.withdrawn = false;
    site.address = "else@cal.test";
    await expect(connect({ calendarId: id })).rejects.toThrow("Sign in as maria@cal.test");
    site.address = "maria@cal.test";
    await connect({ calendarId: id });
    await sync();
    expect(await status()).toMatchObject({ signedOut: false, lastError: null });
  });

  it("forgets the tokens and private copies when disconnected, and keeps what was shared", async () => {
    const shared = (await named("Someone's meeting"))!.id;
    const unsent = await team.events.create(maria, { title: "Never sent", startsAt: new Date(soon(4)), endsAt: new Date(soon(4, 11)), calendarId: id });
    const there = remote("Once").length;
    const calls = site.calls.length;
    await team.calendars.disconnect(maria, id);
    expect((await pool.query("select * from team_calendars")).rows).toEqual([]);
    expect(await seen()).toEqual([]);
    const left = (await pool.query("select id from team_events order by id")).rows.map((r) => r.id);
    expect(left).toEqual([shared, unsent.id].sort());
    expect((await team.events.get(james, shared)).calendar).toBeNull();
    // An ordinary event again, for its maker to change.
    await change(shared, { title: "Ours now" });
    expect(site.calls.length).toBe(calls);
    expect(remote("Once").length).toBe(there);
    for (const x of left) await team.events.remove(maria, x);
  });

  if (provider === "microsoft")
    it("fills in times of a repeating event that come with only what sets them apart", async () => {
      put({ title: "Standup", start: soon(1), location: "Room 1", extra: { type: "seriesMaster" } });
      const master = remote("Standup")[0]!.id;
      for (const d of [1, 2]) put({ title: "", start: soon(d), extra: { type: "occurrence", seriesMasterId: master, subject: undefined, body: undefined, location: undefined, isAllDay: undefined, isOrganizer: undefined, webLink: undefined } });
      await connect();
      await sync();
      expect((await seen()).filter((e) => e.title === "Standup").map((e) => [e.startsAt.toISOString(), e.location])).toEqual([[soon(1), "Room 1"], [soon(2), "Room 1"]]);
    });
});

describe.skipIf(!h)("private events", () => {
  it("are only their maker's, whole series included", async () => {
    const p = (await setup())!;
    const { team, maria, james } = p;
    const base = { title: "Therapy", startsAt: new Date(soon(1)), endsAt: new Date(soon(1, 11)), tz: "UTC" };
    const e = await team.events.create(james, { ...base, isPrivate: true, attendees: [james.user.id, maria.user.id], repeat: { freq: "daily", every: 1, count: 4 } });
    expect(e.attendees).toEqual([james.user.id]);
    const one = await team.events.update(james, e.id, { ...base, title: "Therapy (short)" }, { scope: "this", at: new Date(soon(1)) });
    const later = await team.events.update(james, e.id, { ...base, startsAt: new Date(soon(3, 12)), endsAt: new Date(soon(3, 13)) }, { scope: "following", at: new Date(soon(3)) });
    const range = [new Date(soon(0)), new Date(soon(9))] as const;
    expect((await team.events.between(james, ...range)).length).toBe(4);
    expect(await team.events.between(maria, ...range)).toEqual([]);
    for (const x of [e.id, one.id, later.id]) await expect(team.events.get(maria, x)).rejects.toThrow("doesn't exist");
    expect(await team.search(maria, "Therapy")).toEqual([]);
    await expect(team.events.update(james, e.id, { ...base, isPrivate: false }, { scope: "this", at: new Date(soon(2)) })).rejects.toThrow("all of them");
    await expect(team.events.update(james, e.id, { ...base, guests: "a@b.test" })).rejects.toThrow("can't have guests");
    await team.events.update(james, e.id, { ...base, startsAt: new Date(soon(2)), endsAt: new Date(soon(2, 11)), isPrivate: false }, { scope: "all", at: new Date(soon(2)) });
    expect((await team.events.between(maria, ...range)).map((x) => x.title).sort()).toEqual(["Therapy", "Therapy (short)"]);
    await expect(team.events.update(maria, e.id, { ...base, isPrivate: true })).rejects.toThrow("Only the person who made");
    await p.drop();
  });

  it("share the files added to them once they're shared, and no others", async () => {
    const p = (await setup())!;
    const { team, maria, james } = p;
    const add = async (name: string) => (await team.files.upload(james, { name, bytes: Buffer.from(name), home: "private" })).file.id;
    const says = (...ids: string[]) => ids.map((id) => mentionToken({ kind: "file", id, label: "f" })).join(" ");
    const sees = async (id: string) => team.files.get(maria, id).then(() => true, () => false);
    const base = { title: "Plan", startsAt: new Date(soon(1)), endsAt: new Date(soon(1, 11)), tz: "UTC" };
    const [kept, dropped, own, gone] = [await add("kept"), await add("dropped"), await add("own"), await add("gone")];
    const e = await team.events.create(james, { ...base, isPrivate: true, body: says(kept, dropped, own), uploads: [kept, dropped] });
    expect(await sees(kept)).toBe(false);
    // Deleted in another tab before saving: that mustn't stop the save.
    await team.files.remove(james, gone);
    await team.events.update(james, e.id, { ...base, isPrivate: false, body: says(kept, own, gone), uploads: [gone] });
    expect([await sees(kept), await sees(dropped), await sees(own)]).toEqual([true, false, false]);

    // Made private again, it takes its files along.
    await team.events.update(james, e.id, { ...base, isPrivate: true, body: says(own) });
    expect(await sees(kept)).toBe(false);

    // Added to every time, while the next one has text of its own.
    const r = await team.events.create(james, { ...base, repeat: { freq: "daily", every: 1, count: 4 } });
    await team.events.update(james, r.id, { ...base, body: "Its own" }, { scope: "this", at: new Date(soon(1)) });
    const late = await add("late");
    await team.events.update(james, r.id, { ...base, startsAt: new Date(soon(3)), endsAt: new Date(soon(3, 11)), body: says(late), uploads: [late] }, { scope: "all", at: new Date(soon(3)) });
    expect(await sees(late)).toBe(true);

    // Part of it made private leaves a file the rest still has.
    const rest = await team.events.update(james, r.id, { ...base, title: "Rest", startsAt: new Date(soon(3)), endsAt: new Date(soon(3, 11)), body: says(late) }, { scope: "following", at: new Date(soon(3)) });
    await team.events.update(james, rest.id, { ...base, title: "Rest", startsAt: new Date(soon(3)), endsAt: new Date(soon(3, 11)), body: says(late), isPrivate: true }, { scope: "all", at: new Date(soon(3)) });
    expect(await sees(late)).toBe(true);

    // Both halves of a private event that was split know its files.
    const both = await add("both");
    const q = await team.events.create(james, { ...base, isPrivate: true, body: says(both), uploads: [both], repeat: { freq: "daily", every: 1, count: 4 } });
    const later = await team.events.update(james, q.id, { ...base, title: "Later", startsAt: new Date(soon(3)), endsAt: new Date(soon(3, 11)), body: says(both) }, { scope: "following", at: new Date(soon(3)) });
    await team.events.update(james, later.id, { ...base, title: "Later", startsAt: new Date(soon(3)), endsAt: new Date(soon(3, 11)), body: says(both), isPrivate: false }, { scope: "all", at: new Date(soon(3)) });
    expect(await sees(both)).toBe(true);
    await p.drop();
  });
});
