/**
 * Hearing about notifications outside the app: pushes to browsers someone chose,
 * and a daily email about what's still waiting. Nothing is sent to anyone who
 * hasn't turned it on.
 *
 * Both are worked out from the inbox at the moment they're sent, as the person
 * they're for: what's been read or done, muted, or made private since is left out.
 * Pushes go through the browser's maker. They're encrypted on the way, and still
 * only say what kind of thing it is unless the person asks for more.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { MailError, writeNotice, type PlatformMail } from "@platform/mail";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import type { EntityRef } from "../model";
import { digestDay, FIRST_KINDS, GENERIC, kindOf, NOTICE_KIND_LABEL, NOTICE_KINDS, quietFor, sentence, untilQuiet, waiting, type NoticeKind } from "../notices";
import { validZone } from "../time";
import { TeamError, type Core, type Pointer } from "./core";
import { messages, mutes, noticeSettings, notifications, pushDevices, type NoticeSettingsRow, type NotificationRow, type PushDeviceRow } from "./db/schema";

export interface PushKeys {
  publicKey: string;
  privateKey: string;
  /** Who the push services can write to about problems: `mailto:…` or `https://…`. */
  contact: string;
}
export interface NoticeDeps {
  push?: PushKeys | null | undefined;
  mail?: PlatformMail | null | undefined;
  /** This platform's own address, for links in mail. Never taken from a request. */
  baseUrl?: string | undefined;
  /** Signs the links that turn the digest off. At least 32 characters. */
  secret: string;
  fetch?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
}

export interface NoticeSettings {
  kinds: NoticeKind[];
  details: boolean;
  quietFrom: number | null;
  quietTo: number | null;
  digest: boolean;
  digestHour: number;
  tz: string;
}

/**
 * Where browsers' makers take pushes. A device says where to send its own, so
 * anywhere else is refused: otherwise it could be used to reach into this network.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^(?:[a-z0-9-]+\.)*notify\.windows\.com$/, /^(?:[a-z0-9-]+\.)*push\.apple\.com$/];
const isPushService = (endpoint: string): boolean => {
  const u = URL.canParse(endpoint) ? new URL(endpoint) : null;
  return !!u && endpoint.length <= 2000 && u.protocol === "https:" && !u.port && !u.username && PUSH_HOSTS.some((h) => h.test(u.hostname));
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** If a sender hasn't finished by then, it stopped. */
const LEASE_MS = 2 * MINUTE;
const PUSH_TIMEOUT = 15_000;
/** How long after a digest couldn't be sent it's tried again. */
const DIGEST_WAIT = 30 * MINUTE;
const MAX_DEVICES = 20;
/** Things a digest names before it only counts them. */
const NAMED = 20;

/** Keys for pushes, or null when they're off. */
export function pushFromEnv(env: Record<string, string | undefined>): PushKeys | null {
  const [publicKey, privateKey] = [env.PUSH_PUBLIC_KEY?.trim(), env.PUSH_PRIVATE_KEY?.trim()];
  if (!publicKey && !privateKey) return null;
  if (!publicKey || !privateKey) throw new Error("Set both PUSH_PUBLIC_KEY and PUSH_PRIVATE_KEY, or neither.");
  const contact = env.PUSH_CONTACT?.trim() ?? "";
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(contact)) throw new Error("PUSH_CONTACT must be mailto: and an email address, or an https:// address.");
  if (Buffer.from(publicKey, "base64url").length !== 65 || Buffer.from(privateKey, "base64url").length !== 32) throw new Error("PUSH_PUBLIC_KEY and PUSH_PRIVATE_KEY aren't a pair of keys. Make them with the push-keys script.");
  return { publicKey, privateKey, contact };
}
export const newPushKeys = async (): Promise<{ publicKey: string; privateKey: string }> => (await import("web-push")).generateVAPIDKeys();

export function createNotices(core: Core, deps?: NoticeDeps) {
  const { db } = core;
  const { push = null, mail = null, fetch: go = fetch, now = () => new Date() } = deps ?? {};
  const base = deps?.baseUrl?.replace(/\/+$/, "");
  if (deps && deps.secret.length < 32) throw new Error("The mail secret must be at least 32 characters.");
  if (mail && !base) throw new Error("The digest needs this platform's own address.");
  type Who = Pick<NoticeSettingsRow, "workspaceId" | "userId">;
  const who = (s: Session): Who => ({ workspaceId: s.workspaceId, userId: s.user.id });
  const settingsOf = (w: Who) => and(eq(noticeSettings.workspaceId, w.workspaceId), eq(noticeSettings.userId, w.userId));
  const devicesOf = (w: Who) => and(eq(pushDevices.workspaceId, w.workspaceId), eq(pushDevices.userId, w.userId));
  const mutesOf = (w: Who) => and(eq(mutes.workspaceId, w.workspaceId), eq(mutes.userId, w.userId));
  const inboxOf = (w: Who) => and(eq(notifications.workspaceId, w.workspaceId), eq(notifications.userId, w.userId));
  const first = (tz: string): NoticeSettings => ({ kinds: FIRST_KINDS, details: false, quietFrom: null, quietTo: null, digest: false, digestHour: 8, tz });

  /** The person as they'd be signed in, or null if they've left. */
  function sessionOf(w: Who): Session | null {
    const m = core.auth.listWorkspaceMembers(w.workspaceId).find((x) => x.user.id === w.userId);
    return m ? { user: m.user, workspaceId: w.workspaceId } : null;
  }

  /** What's muted for a message is its conversation: the thread it's in. */
  async function normal(p: Pointer): Promise<Pointer> {
    if (p.kind !== "message") return p;
    const [m] = await db.select({ parentId: messages.parentId }).from(messages).where(eq(messages.id, p.id));
    return { kind: "message", id: m?.parentId ?? p.id };
  }

  /** Those of these this person asked to hear about, hasn't dealt with, and may still see. */
  async function wanted(s: Session, settings: Pick<NoticeSettings, "kinds">, rows: NotificationRow[]): Promise<{ row: NotificationRow; about: EntityRef }[]> {
    const open = rows.filter((r) => !r.readAt && !r.doneAt && settings.kinds.includes(kindOf(r.type)));
    if (!open.length) return [];
    const said = open.flatMap((r) => (r.kind === "message" ? [r.entityId] : []));
    const [muted, where, refs] = await Promise.all([
      db.select().from(mutes).where(mutesOf(who(s))),
      said.length ? db.select({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId }).from(messages).where(inArray(messages.id, said)) : [],
      core.resolve(s, open.map((r) => ({ kind: r.kind, id: r.entityId }))),
    ]);
    const isMuted = new Set(muted.map((m) => `${m.kind}:${m.entityId}`));
    return open.flatMap((row) => {
      const about = refs.get(`${row.kind}:${row.entityId}`);
      const m = where.find((x) => row.kind === "message" && x.id === row.entityId);
      const names = [`${row.kind}:${row.entityId}`, ...(m ? [`channel:${m.channelId}`, `message:${m.parentId ?? m.id}`] : [])];
      return about && !names.some((n) => isMuted.has(n)) ? [{ row, about }] : [];
    });
  }

  // ---- Pushes

  /** `gone` when the browser no longer takes them, and `later` when it's worth trying again. */
  async function sendTo(d: PushDeviceRow, payload: { body: string; url: string; tag: string }, ttl: number): Promise<"sent" | "gone" | "later" | "refused"> {
    try {
      const { generateRequestDetails } = await import("web-push");
      const r = generateRequestDetails({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, JSON.stringify(payload), {
        vapidDetails: { subject: push!.contact, publicKey: push!.publicKey, privateKey: push!.privateKey },
        TTL: ttl,
        // One that's still waiting is replaced by a newer one about the same thing.
        topic: createHash("sha256").update(`${d.id} ${payload.tag}`).digest("base64url").slice(0, 32),
      });
      const { "Content-Length": _, ...headers } = r.headers as Record<string, string | number>;
      const res = await go(r.endpoint, { method: "POST", headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])), body: new Uint8Array(r.body!), redirect: "error", signal: AbortSignal.timeout(PUSH_TIMEOUT) });
      await res.body?.cancel();
      if (res.ok) return "sent";
      if (res.status === 404 || res.status === 410) return "gone";
      if (res.status === 429 || res.status >= 500) return "later";
      console.error(`${new URL(d.endpoint).hostname} refused a push (${res.status}).`);
      return "refused";
    } catch (e) {
      // The address is as good as a password for the browser, so it's never logged.
      console.error(`Couldn't push through ${new URL(d.endpoint).hostname}: ${(e as Error).name}`);
      return "later";
    }
  }

  async function pushTo(w: Who): Promise<number> {
    const at = now();
    const lease = new Date(at.getTime() + LEASE_MS);
    // Claimed first, so two workers don't both send it.
    const rows = await db.update(notifications).set({ pushAt: lease }).where(and(inboxOf(w), isNotNull(notifications.pushAt), lte(notifications.pushAt, at))).returning();
    if (!rows.length) return 0;
    /** Unless something new has happened to it meanwhile. */
    const then = (pushAt: Date | null, ids: string[]) => (ids.length ? db.update(notifications).set({ pushAt }).where(and(inArray(notifications.id, ids), eq(notifications.pushAt, lease))) : undefined);
    const s = sessionOf(w);
    const [[settings], devices] = await Promise.all([db.select().from(noticeSettings).where(settingsOf(w)), db.select().from(pushDevices).where(devicesOf(w))]);
    const items = s && settings && devices.length ? await wanted(s, settings, rows) : [];
    const ids = items.map((i) => i.row.id);
    await then(null, rows.map((r) => r.id).filter((id) => !ids.includes(id)));
    if (!s || !settings || !items.length) return 0;
    const quiet = quietFor(settings, at);
    if (quiet) {
      await then(new Date(Math.floor(at.getTime() / MINUTE) * MINUTE + quiet * MINUTE), ids);
      return 0;
    }
    const [{ row, about }] = items as [(typeof items)[number]];
    const payload =
      items.length > 1
        ? { body: `${waiting(items.length)}.`, url: "/inbox", tag: "waiting" }
        : { body: settings.details ? sentence({ type: row.type, actorName: core.nameOf(s, row.actorId), title: about.title }) : GENERIC[row.type], url: about.href, tag: `${row.kind}:${row.entityId}` };
    // A device that's off now mustn't be told once quiet hours have begun.
    const ttl = Math.min(DAY / 1000, (untilQuiet(settings, at) ?? Infinity) * 60 - at.getUTCSeconds());
    const results = await Promise.all(devices.map((d) => sendTo(d, payload, ttl)));
    const gone = devices.filter((_, i) => results[i] === "gone").map((d) => d.id);
    if (gone.length) await db.delete(pushDevices).where(inArray(pushDevices.id, gone));
    const age = at.getTime() - Math.max(...items.map((i) => i.row.createdAt.getTime()));
    const again = !results.includes("sent") && results.includes("later") && age < DAY;
    await then(again ? new Date(at.getTime() + Math.min(HOUR, Math.max(MINUTE, age))) : null, ids);
    return results.filter((r) => r === "sent").length;
  }

  // ---- The digest

  const sign = (body: string) => createHmac("sha256", deps!.secret).update(`team digest off\n${body}`).digest("base64url");
  function offUrl(w: Who): string {
    const body = Buffer.from(JSON.stringify([w.workspaceId, w.userId])).toString("base64url");
    return `${base}/api/notifications/off?t=${body}.${sign(body)}`;
  }
  function readOff(token: string): Who | null {
    const [body = "", sig = ""] = token.split(".");
    if (!deps) return null;
    const [a, b] = [Buffer.from(sig), Buffer.from(sign(body))];
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const [workspaceId, userId] = JSON.parse(Buffer.from(body, "base64url").toString()) as [string, string];
    return { workspaceId, userId };
  }

  async function digestFor(seen: NoticeSettingsRow): Promise<boolean> {
    const at = now();
    const day = digestDay(at, seen.tz, seen.digestHour);
    if ((seen.digestDay && seen.digestDay >= day) || quietFor(seen, at)) return false;
    const held = new Date(at.getTime() + DIGEST_WAIT);
    const [settings] = await db
      .update(noticeSettings)
      .set({ digestHeldUntil: held })
      .where(and(settingsOf(seen), eq(noticeSettings.digest, true), seen.digestDay ? eq(noticeSettings.digestDay, seen.digestDay) : isNull(noticeSettings.digestDay), or(isNull(noticeSettings.digestHeldUntil), lte(noticeSettings.digestHeldUntil, at))))
      .returning();
    if (!settings) return false;
    const s = sessionOf(settings);
    const rows = s ? await db.select().from(notifications).where(and(inboxOf(settings), isNull(notifications.readAt), isNull(notifications.doneAt))).orderBy(desc(notifications.createdAt)).limit(500) : [];
    const items = s ? await wanted(s, settings, rows) : [];
    // The same things every morning would soon go unread.
    const fresh = items.some((i) => !settings.digestedAt || i.row.createdAt > settings.digestedAt);
    if (s && fresh) {
      const counts = (Object.keys(NOTICE_KINDS) as NoticeKind[]).flatMap((k) => {
        const n = items.filter((i) => kindOf(i.row.type) === k).length;
        return n ? [`${NOTICE_KIND_LABEL[k]}: ${n}`] : [];
      });
      const named = settings.details ? items.slice(0, NAMED) : [];
      const more = items.length - named.length;
      const message = writeNotice({
        to: s.user.email,
        subject: waiting(items.length),
        lines: [`${waiting(items.length)} in your inbox.`, ...(settings.details ? [] : counts)],
        items: named.map(({ row, about }) => ({ words: sentence({ type: row.type, actorName: core.nameOf(s, row.actorId), title: about.title }), url: `${base}${about.href}` })),
        open: { url: `${base}/inbox`, words: named.length && more ? `Open your inbox for ${more} more` : "Open your inbox" },
        off: { url: offUrl(settings), words: "Stop this daily email" },
      });
      try {
        const id = createHash("sha256").update(`${settings.workspaceId} ${settings.userId} ${day}`).digest("hex").slice(0, 32);
        await mail!.send({ ...message, id: `digest-${id}@${new URL(base!).hostname}` });
      } catch (e) {
        if (!(e instanceof MailError)) throw e;
        console.error(`Couldn't send a digest: ${e.message}`);
        // Held already, so it's tried again after a while.
        if (!e.permanent) return false;
      }
    }
    await db.update(noticeSettings).set({ digestDay: day, digestedAt: at, digestHeldUntil: null }).where(and(settingsOf(settings), eq(noticeSettings.digestHeldUntil, held)));
    return fresh;
  }

  // ---- What people choose

  const rowOf = async (s: Session): Promise<NoticeSettingsRow | undefined> => (await db.select().from(noticeSettings).where(settingsOf(who(s))))[0];

  function check(input: NoticeSettings): NoticeSettings {
    const kinds = (Object.keys(NOTICE_KINDS) as NoticeKind[]).filter((k) => input.kinds.includes(k));
    const isMinute = (n: number) => Number.isInteger(n) && n >= 0 && n < 24 * 60;
    if ((input.quietFrom === null) !== (input.quietTo === null)) throw new TeamError("invalid", "Say both when quiet hours start and when they end.");
    if (input.quietFrom !== null && input.quietTo !== null) {
      if (!isMinute(input.quietFrom) || !isMinute(input.quietTo)) throw new TeamError("invalid", "Those quiet hours aren't times of the day.");
      if (input.quietFrom === input.quietTo) throw new TeamError("invalid", "Quiet hours can't start and end at the same time.");
    }
    if (!Number.isInteger(input.digestHour) || input.digestHour < 0 || input.digestHour > 23) throw new TeamError("invalid", "Choose an hour for the daily email.");
    if (input.digest && !mail) throw new TeamError("invalid", "This server doesn't send mail.");
    return { ...input, kinds, tz: validZone(input.tz) };
  }

  return {
    /** What this server can do. */
    offered: { push: push?.publicKey ?? null, digest: !!mail },

    async settings(session: Session | null, tz = "UTC"): Promise<{ settings: NoticeSettings; devices: Pick<PushDeviceRow, "id" | "label" | "createdAt">[]; muted: EntityRef[] }> {
      const s = core.allow(session, "viewer");
      const [row, devices, muted] = await Promise.all([rowOf(s), db.select({ id: pushDevices.id, label: pushDevices.label, createdAt: pushDevices.createdAt }).from(pushDevices).where(devicesOf(who(s))).orderBy(asc(pushDevices.createdAt)), db.select().from(mutes).where(mutesOf(who(s))).orderBy(desc(mutes.createdAt))]);
      const refs = await core.resolve(s, muted.map((m) => ({ kind: m.kind, id: m.entityId })));
      return { settings: row ?? first(validZone(tz)), devices, muted: [...refs.values()] };
    },

    async save(session: Session | null, input: NoticeSettings): Promise<void> {
      const s = core.allow(session, "viewer");
      const set = check(input);
      await db.transaction(async (tx) => {
        const [old] = await tx.select().from(noticeSettings).where(settingsOf(who(s))).for("update");
        // Turned on now, or moved to another hour: the next one is the next time it's that hour.
        const starts = set.digest && (!old?.digest || old.digestHour !== set.digestHour || old.tz !== set.tz);
        const next = { ...set, ...(starts ? { digestDay: digestDay(now(), set.tz, set.digestHour), digestHeldUntil: null } : {}), ...(set.digest && !old?.digest ? { digestedAt: null } : {}) };
        await tx.insert(noticeSettings).values({ ...who(s), ...next }).onConflictDoUpdate({ target: [noticeSettings.workspaceId, noticeSettings.userId], set: next });
      });
    },

    /** Turns pushes on in one browser. Returns what to call it when turning them off. */
    async addDevice(session: Session | null, input: { endpoint: string; p256dh: string; auth: string; label: string; tz: string; replaces?: string | undefined }): Promise<string> {
      const s = core.allow(session, "viewer");
      if (!push) throw new TeamError("invalid", "This server doesn't send notifications to browsers.");
      if (!isPushService(input.endpoint)) throw new TeamError("invalid", "This browser gets its notifications from somewhere this server doesn't know.");
      const key = Buffer.from(input.p256dh, "base64url");
      if (key.length !== 65 || key[0] !== 4 || Buffer.from(input.auth, "base64url").length !== 16) throw new TeamError("invalid", "The browser didn't give what's needed. Try again.");
      return db.transaction(async (tx) => {
        await tx.insert(noticeSettings).values({ ...who(s), ...first(validZone(input.tz)) }).onConflictDoNothing();
        // Held, so two at once can't go past the limit.
        await tx.select().from(noticeSettings).where(settingsOf(who(s))).for("update");
        if (input.replaces) await tx.delete(pushDevices).where(and(devicesOf(who(s)), eq(pushDevices.endpoint, input.replaces)));
        const known = await tx.select({ endpoint: pushDevices.endpoint }).from(pushDevices).where(devicesOf(who(s)));
        if (known.length >= MAX_DEVICES && !known.some((d) => d.endpoint === input.endpoint)) throw new TeamError("invalid", `You can turn this on in ${MAX_DEVICES} browsers. Remove one first.`);
        const set = { ...who(s), id: newId("dev"), p256dh: input.p256dh, auth: input.auth, label: input.label.slice(0, 80) || "A browser" };
        // A browser belongs to whoever turned it on there last.
        const [row] = await tx.insert(pushDevices).values({ ...set, endpoint: input.endpoint, createdAt: now() }).onConflictDoUpdate({ target: pushDevices.endpoint, set }).returning();
        return row!.id;
      });
    },

    async removeDevice(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.delete(pushDevices).where(and(devicesOf(who(s)), eq(pushDevices.id, id)));
    },

    /** When someone signs out of a browser, or someone else signs in. `id` is only in that browser. */
    async forgetDevice(id: string, unlessOf?: string): Promise<void> {
      const [d] = await db.select().from(pushDevices).where(eq(pushDevices.id, id));
      if (d && d.userId !== unlessOf) await db.delete(pushDevices).where(eq(pushDevices.id, id));
    },

    /** Whether something is muted for this person, or null if they hear nothing outside the app anyway. */
    async muted(session: Session | null, about: Pointer): Promise<boolean | null> {
      const s = core.allow(session, "viewer");
      const [row, [device]] = await Promise.all([rowOf(s), db.select({ id: pushDevices.id }).from(pushDevices).where(devicesOf(who(s))).limit(1)]);
      if (!device && !row?.digest) return null;
      const p = await normal(about);
      return (await db.select().from(mutes).where(and(mutesOf(who(s)), eq(mutes.kind, p.kind), eq(mutes.entityId, p.id)))).length > 0;
    },

    /** Stops or starts hearing about a channel or a thing outside the app. It still shows in the inbox. */
    async mute(session: Session | null, about: Pointer, on: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      const p = await normal(about);
      if (on) {
        await core.mustSee(s, p);
        await db.insert(mutes).values({ ...who(s), kind: p.kind, entityId: p.id }).onConflictDoNothing();
      } else await db.delete(mutes).where(and(mutesOf(who(s)), eq(mutes.kind, p.kind), eq(mutes.entityId, p.id)));
    },

    /** Whether a link from a digest is one of ours. */
    isOffLink: (token: string): boolean => readOff(token) !== null,
    /** Turns off the digest a link came in. Needs no sign-in: the link is only in that person's mail. */
    async turnOff(token: string): Promise<boolean> {
      const w = readOff(token);
      if (!w) return false;
      await db.update(noticeSettings).set({ digest: false }).where(settingsOf(w));
      return true;
    },

    /** Worker: sends the pushes that are due. Returns how many went. */
    async push(): Promise<number> {
      if (!push) return 0;
      const due = await db.selectDistinct({ workspaceId: notifications.workspaceId, userId: notifications.userId }).from(notifications).where(and(isNotNull(notifications.pushAt), lte(notifications.pushAt, now()))).limit(100);
      let sent = 0;
      for (const w of due) sent += await pushTo(w);
      return sent;
    },

    /** Worker: sends the daily emails that are due. Returns how many went. */
    async sendDigests(): Promise<number> {
      if (!mail) return 0;
      let sent = 0;
      for (const w of await db.select().from(noticeSettings).where(eq(noticeSettings.digest, true)))
        try {
          if (await digestFor(w)) sent++;
        } catch (e) {
          // One that can't be written mustn't stop the rest.
          console.error("Couldn't write a digest:", e);
        }
      return sent;
    },
  };
}
