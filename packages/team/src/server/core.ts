/**
 * What every team app shares: who may do what, links between things,
 * notifications, search and live events.
 *
 * The rule for links: anyone can link to anything they can see, but a link
 * never grants access. What each person is shown is always resolved as them.
 */
import { RANK, type Auth, type Member, type Role, type Session } from "@platform/auth";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import { and, desc, eq, exists, ilike, inArray, isNull, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { EntityRef, LiveTopic } from "../model";
import { NO_RULES, reachesInbox, type InboxRules } from "../notices";
import { findMentions, plainText } from "../text/index";
import { activity, channelMembers, comments, counters, dayPlans, favourites, inboxRules, links, messagePins, messageReminders, mutes, notifications, pushDevices, savedMessages, shares, type NotificationType } from "./db/schema";
import { LIVE_CHANNEL } from "./live";

export type TeamErrorCode = "not_found" | "invalid" | "conflict";
export class TeamError extends Error {
  override name = "TeamError";
  constructor(
    readonly code: TeamErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type Tx = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/** How long a notification waits before it's pushed. Someone with the app open sees it there first. */
export const PUSH_DELAY_MS = 5_000;
/** Links read at a time when gathering what's around several things, and how often at most. */
const LINK_BATCH = 500;
/** How many a "Linked" list shows. */
const LINKED = 200;
const LINK_BATCHES = 20;

/** How a kind of thing is looked up. Other modules (such as Docket) add their own. */
export interface EntityProvider {
  kind: string;
  /** The ones of `ids` this person may see. Leave out the rest. */
  resolve(tx: Tx, s: Session, ids: string[]): Promise<EntityRef[]>;
  /** Matches for a search. Leave out for kinds that aren't searched. */
  search?(s: Session, q: string, limit: number): Promise<EntityRef[]>;
  /** What one says, as this person may read it. Leave out for kinds with nothing to read. */
  read?(tx: Tx, s: Session, id: string): Promise<Reading | null>;
  /** The IDs of ones a text points at in some way of its own, such as by their address. */
  find?(text: string): string[];
  /** Told when a text first points at ones it found. */
  found?(tx: Tx, s: Session, ids: string[]): Promise<void>;
  /** For ones that have become part of another: which, by the old ID. */
  now?(tx: Tx, ids: string[]): Promise<Map<string, string>>;
  /** Whose it is, or null if everyone can see it. With this, its owner can share it with the people in a conversation. */
  owner?(tx: Tx, s: Session, id: string): Promise<string | null>;
  /** What it's a part of, for something that's seen by whoever sees that, as a row is by those who see its database. */
  partOf?(tx: Tx, s: Session, id: string): Promise<Pointer | null>;
}

export interface Reading {
  /** All of it, as plain text. */
  text: string;
  /** The part worth quoting in something made from it, and who said it. */
  quote?: { by: string; text: string } | undefined;
}

export interface Pointer {
  kind: string;
  id: string;
}

/** A pattern for all of this, wherever it is in a text. */
export const containing = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/** The same for what someone typed to search for. */
export const like = (q: string): string => containing(q.trim().slice(0, 200));
/**
 * Text people wrote that says this. Links in it are stored as `@[Label](kind:id)`: the label
 * counts, but not the ID, whose random letters can spell a short word. The first match is for
 * the search index, which only knows the text as it's stored.
 */
export const says = (body: AnyPgColumn, q: string) => and(ilike(body, like(q)), sql`regexp_replace(${body}, '(@\\[[^]\\n]{1,200}\\])\\([a-z]{2,16}:[A-Za-z0-9_]{1,64}\\)', '\\1', 'g') ILIKE ${like(q)}`);

export function required(value: string, what: string, max: number): string {
  const text = value.trim();
  if (!text) throw new TeamError("invalid", `${what} can't be empty.`);
  if (text.length > max) throw new TeamError("invalid", `${what} is too long (${max.toLocaleString("en-GB")} characters at most).`);
  return text;
}

export function optional(value: string | undefined, what: string, max: number): string {
  const text = (value ?? "").trim();
  if (text.length > max) throw new TeamError("invalid", `${what} is too long (${max.toLocaleString("en-GB")} characters at most).`);
  return text;
}

export function createCore({ db, auth }: { db: Database; auth: Auth }) {
  const providers = new Map<string, EntityProvider>();

  function allow(session: Session | null, role: Role): Session {
    auth.requireWorkspaceRole(session, session?.workspaceId ?? "", role);
    return session!;
  }

  const isAdmin = (s: Session): boolean => members(s).some((m) => m.user.id === s.user.id && m.role === "admin");
  const members = (s: Session): Member[] => auth.listWorkspaceMembers(s.workspaceId);
  const nameOf = (s: Session, id: string | null): string | null => (id ? (members(s).find((m) => m.user.id === id)?.user.name ?? "Former member") : null);

  /** Whether someone is in a workspace and may do what `role` may, for what happens without them. */
  function canStill(workspaceId: string, userId: string, role: Role): boolean {
    const member = auth.listWorkspaceMembers(workspaceId).find((m) => m.user.id === userId);
    return !!member && RANK[member.role] >= RANK[role];
  }

  function mustBeMember(s: Session, userId: string | null): string | null {
    if (userId && !members(s).some((m) => m.user.id === userId)) throw new TeamError("invalid", "That person isn't in this workspace.");
    return userId;
  }

  /** Tells open pages something changed. Sent when the transaction commits, to `to` only if given. */
  async function emit(tx: Tx, s: { workspaceId: string }, topic: LiveTopic, id?: string, to?: string[], data?: string): Promise<void> {
    let payload = JSON.stringify({ w: s.workspaceId, topic, id, to, data });
    // PostgreSQL limits payloads to 8000 bytes. Without the ID there's nothing private left to send.
    if (Buffer.byteLength(payload) > 7800) payload = JSON.stringify({ w: s.workspaceId, topic });
    await tx.execute(sql`select pg_notify(${LIVE_CHANNEL}, ${payload})`);
  }

  async function resolve(s: Session, pointers: Pointer[], tx: Tx = db): Promise<Map<string, EntityRef>> {
    const byKind = new Map<string, Set<string>>();
    for (const p of pointers) byKind.set(p.kind, (byKind.get(p.kind) ?? new Set()).add(p.id));
    const out = new Map<string, EntityRef>();
    for (const [kind, ids] of byKind) {
      if (kind === "user") {
        for (const m of members(s)) if (ids.has(m.user.id)) out.set(`user:${m.user.id}`, { kind, id: m.user.id, title: m.user.name, href: `/chat/with/${m.user.id}` });
        continue;
      }
      for (const ref of (await providers.get(kind)?.resolve(tx, s, [...ids])) ?? []) out.set(`${kind}:${ref.id}`, ref);
    }
    return out;
  }

  /** The same, with anything that has become part of another thing replaced by that. */
  async function current<T extends Pointer>(tx: Tx, pointers: T[]): Promise<T[]> {
    let out = pointers;
    for (const p of providers.values()) {
      const ids = p.now ? out.filter((x) => x.kind === p.kind).map((x) => x.id) : [];
      const into = ids.length ? await p.now!(tx, ids) : null;
      if (into?.size) out = out.map((x) => (x.kind === p.kind && into.has(x.id) ? { ...x, id: into.get(x.id)! } : x));
    }
    return out;
  }

  /** The thing, if this person may see it; otherwise "not found". */
  async function mustSee(s: Session, p: Pointer, tx: Tx = db): Promise<EntityRef> {
    // `resolve` keys by the ID asked for, except that comments and similar report their parent.
    const ref = (await providers.get(p.kind)?.resolve(tx, s, [p.id]))?.[0];
    if (!ref) throw new TeamError("not_found", "That doesn't exist, or you can't see it.");
    return ref;
  }

  /** What a thing says, if this person may see it and there's anything to read. */
  const read = async (s: Session, p: Pointer, tx: Tx = db): Promise<Reading | null> => (await providers.get(p.kind)?.read?.(tx, s, p.id)) ?? null;

  /** True for things shared with a conversation this person is in. Leaving it, or being taken out, ends that at once. */
  const sharedWith = (s: Session, kind: string, id: SQLWrapper): SQL =>
    exists(
      db
        .select({ x: sql`1` })
        .from(shares)
        .innerJoin(channelMembers, and(eq(channelMembers.channelId, shares.channelId), eq(channelMembers.userId, s.user.id)))
        .where(and(eq(shares.workspaceId, s.workspaceId), eq(shares.kind, kind), eq(shares.entityId, sql`${id}`))),
    );

  /** Everyone a thing is shared with. */
  const shareAudience = async (tx: Tx, kind: string, id: string): Promise<string[]> =>
    (await tx.selectDistinct({ id: channelMembers.userId }).from(shares).innerJoin(channelMembers, eq(channelMembers.channelId, shares.channelId)).where(and(eq(shares.kind, kind), eq(shares.entityId, id)))).map((m) => m.id);

  /** Which of these are shared with anyone. */
  const sharedOnes = async (kind: string, ids: string[]): Promise<Set<string>> =>
    new Set(ids.length ? (await db.selectDistinct({ id: shares.entityId }).from(shares).where(and(eq(shares.kind, kind), inArray(shares.entityId, ids)))).map((r) => r.id) : []);

  const unshareAll = async (tx: Tx, kind: string, ids: string[]): Promise<void> => {
    if (ids.length) await tx.delete(shares).where(and(eq(shares.kind, kind), inArray(shares.entityId, ids)));
  };

  /** What someone has chosen to keep out of their inbox. */
  async function rulesOf(tx: Tx, workspaceId: string, userId: string): Promise<InboxRules> {
    const [row] = await tx.select().from(inboxRules).where(and(eq(inboxRules.workspaceId, workspaceId), eq(inboxRules.userId, userId)));
    return row ? { offTypes: row.offTypes, offSources: row.offSources, pinned: row.pinned } : NO_RULES;
  }

  /** Puts something in someone's inbox. False if it isn't for them: they did it, can't see it, or keep it out. */
  async function notify(tx: Tx, s: { workspaceId: string; user?: Session["user"] }, userId: string, type: NotificationType, about: Pointer, excerpt: string): Promise<boolean> {
    if (userId === s.user?.id) return false;
    const member = auth.listWorkspaceMembers(s.workspaceId).find((m) => m.user.id === userId);
    if (!member) return false;
    if (!reachesInbox(await rulesOf(tx, s.workspaceId, userId), type, about.kind)) return false;
    const visible = await providers.get(about.kind)?.resolve(tx, { user: member.user, workspaceId: s.workspaceId }, [about.id]);
    if (!visible?.length) return false;
    const now = new Date();
    // Whether they want this one is asked when it's sent, as that may change until then.
    const [device] = await tx.select({ id: pushDevices.id }).from(pushDevices).where(and(eq(pushDevices.workspaceId, s.workspaceId), eq(pushDevices.userId, userId))).limit(1);
    const fresh = { actorId: s.user?.id ?? null, excerpt: plainText(excerpt), createdAt: now, readAt: null, pushAt: device ? new Date(now.getTime() + (type === "call" ? 0 : PUSH_DELAY_MS)) : null, pushTo: null };
    await tx
      .insert(notifications)
      .values({ id: newId("ntf"), workspaceId: s.workspaceId, userId, type, kind: about.kind, entityId: about.id, ...fresh })
      .onConflictDoUpdate({
        target: [notifications.workspaceId, notifications.userId, notifications.type, notifications.kind, notifications.entityId],
        targetWhere: isNull(notifications.doneAt),
        set: fresh,
      });
    await emit(tx, s, "inbox", undefined, [userId]);
    return true;
  }

  /**
   * Records what a text points at, replacing what an earlier version of it
   * did, and notifies people newly mentioned, unless `quiet`. Returns who that was.
   */
  async function recordText(tx: Tx, s: Session, from: Pointer, body: string, about: Pointer = from, quiet = false): Promise<string[]> {
    const mine = and(eq(links.fromKind, from.kind), eq(links.fromId, from.id), eq(links.source, "mention"));
    const before = await tx.select().from(links).where(mine);
    const had = new Set(before.map((l) => `${l.toKind}:${l.toId}`));
    const named = (await current(tx, findMentions(body))).filter((m) => !(m.kind === from.kind && m.id === from.id) && (m.kind === "user" || (providers.has(m.kind) && !providers.get(m.kind)!.find)));
    const now = [...new Map([...named, ...[...providers.values()].flatMap((p) => (p.find?.(body) ?? []).map((id) => ({ kind: p.kind, id })))].map((m) => [`${m.kind}:${m.id}`, m])).values()];
    const has = new Set(now.map((m) => `${m.kind}:${m.id}`));
    const gone = before.filter((l) => !has.has(`${l.toKind}:${l.toId}`));
    if (gone.length) await tx.delete(links).where(and(mine, or(...gone.map((l) => and(eq(links.toKind, l.toKind), eq(links.toId, l.toId))))));
    const added = now.filter((m) => !had.has(`${m.kind}:${m.id}`));
    if (added.length)
      await tx
        .insert(links)
        .values(added.map((m) => ({ workspaceId: s.workspaceId, fromKind: from.kind, fromId: from.id, toKind: m.kind, toId: m.id, source: "mention" as const })))
        .onConflictDoNothing();
    for (const p of providers.values()) {
      const ids = p.found ? added.filter((m) => m.kind === p.kind).map((m) => m.id) : [];
      if (ids.length) await p.found!(tx, s, ids);
    }
    const people = added.filter((m) => m.kind === "user").map((m) => m.id);
    if (!quiet) for (const id of people) await notify(tx, s, id, "mention", about, body);
    return people;
  }

  /** Records that `made` was created from `source`, which this person must be able to see. */
  async function linkSource(tx: Tx, s: Session, made: Pointer, source: Pointer): Promise<void> {
    await mustSee(s, source, tx);
    [source] = (await current(tx, [source])) as [Pointer];
    await tx.insert(links).values({ workspaceId: s.workspaceId, fromKind: made.kind, fromId: made.id, toKind: source.kind, toId: source.id, source: "source" }).onConflictDoNothing();
  }

  /** Everything linked to or from a thing that this person can see. People aren't listed. */
  async function linked(s: Session, p: Pointer): Promise<EntityRef[]> {
    const refs = new Map<string, EntityRef>();
    // Links with things in the trash, or that this person can't see, mustn't crowd out the rest, so it reads on until there's enough.
    for (let batch = 0; batch < LINK_BATCHES && refs.size < LINKED; batch++) {
      const rows = await db
        .select()
        .from(links)
        .where(and(eq(links.workspaceId, s.workspaceId), or(and(eq(links.fromKind, p.kind), eq(links.fromId, p.id)), and(eq(links.toKind, p.kind), eq(links.toId, p.id)))))
        .orderBy(links.createdAt, links.fromKind, links.fromId, links.toKind, links.toId, links.source)
        .limit(LINK_BATCH)
        .offset(batch * LINK_BATCH);
      const others = rows.map((l) => (l.fromKind === p.kind && l.fromId === p.id ? { kind: l.toKind, id: l.toId } : { kind: l.fromKind, id: l.fromId })).filter((o) => o.kind !== "user");
      for (const r of (await resolve(s, others)).values()) if (!(r.kind === p.kind && r.id === p.id) && refs.size < LINKED) refs.set(r.href, r);
      if (rows.length < LINK_BATCH) break;
    }
    return [...refs.values()];
  }

  /** Things pointing at any of these, or pointed at by them, that this person can see, the newest links first, with when they were linked. */
  async function linksOf(s: Session, all: Pointer[], limit = 500): Promise<{ ref: EntityRef; at: Date }[]> {
    if (!all.length) return [];
    const byKind = new Map<string, string[]>();
    for (const p of all) byKind.set(p.kind, [...(byKind.get(p.kind) ?? []), p.id]);
    const touching = [...byKind].flatMap(([kind, ids]) => [and(eq(links.fromKind, kind), inArray(links.fromId, ids)), and(eq(links.toKind, kind), inArray(links.toId, ids))]);
    const own = new Set(all.map((p) => `${p.kind}:${p.id}`));
    const refs = new Map<string, { ref: EntityRef; at: Date }>();
    // Links from things this person can't see mustn't crowd out the rest, so it reads on until there's enough.
    for (let batch = 0; batch < LINK_BATCHES && refs.size < limit; batch++) {
      const rows = await db.select().from(links).where(and(eq(links.workspaceId, s.workspaceId), or(...touching))).orderBy(desc(links.createdAt), links.fromKind, links.fromId, links.toKind, links.toId, links.source).limit(LINK_BATCH).offset(batch * LINK_BATCH);
      const others = rows.flatMap((l) => [{ kind: l.fromKind, id: l.fromId, at: l.createdAt }, { kind: l.toKind, id: l.toId, at: l.createdAt }]).filter((o) => o.kind !== "user" && !own.has(`${o.kind}:${o.id}`));
      const seen = await resolve(s, others);
      // A comment is shown as what it was made on, which may be one of these, and as of when it was said.
      const said = others.filter((o) => o.kind === "comment");
      const on = new Map((said.length ? await db.select({ id: comments.id, kind: comments.kind, entityId: comments.entityId }).from(comments).where(inArray(comments.id, said.map((o) => o.id))) : []).map((c) => [c.id, `${c.kind}:${c.entityId}`]));
      const since = new Map<string, Date>();
      for (const o of others) {
        const key = o.kind === "comment" ? on.get(o.id) : `${o.kind}:${o.id}`;
        if (key && !since.has(key)) since.set(key, o.at);
      }
      for (const [key, ref] of seen) {
        if (own.has(`${ref.kind}:${ref.id}`) || refs.size >= limit || refs.has(ref.href)) continue;
        refs.set(ref.href, { ref, at: since.get(`${ref.kind}:${ref.id}`) ?? since.get(key) ?? rows[0]!.createdAt });
      }
      if (rows.length < LINK_BATCH) break;
    }
    return [...refs.values()];
  }
  const linkedToAny = async (s: Session, all: Pointer[], limit?: number): Promise<EntityRef[]> => (await linksOf(s, all, limit)).map((l) => l.ref);

  /** Tells people who have these among their favourites, wherever they are in the app, as their sidebar may be out of date. */
  async function tellFavourites(tx: Tx, s: { workspaceId: string }, kind: string, ids: string[]): Promise<void> {
    const who = ids.length ? await tx.selectDistinct({ id: favourites.userId }).from(favourites).where(and(eq(favourites.workspaceId, s.workspaceId), eq(favourites.kind, kind), inArray(favourites.entityId, ids))) : [];
    if (who.length) await emit(tx, s, "favourites", undefined, who.map((w) => w.id));
  }

  /** Takes something that went to the trash off everyone's list of things to look at. */
  async function hush(tx: Tx, s: { workspaceId: string }, kind: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const told = await tx.delete(notifications).where(and(eq(notifications.kind, kind), inArray(notifications.entityId, ids))).returning({ userId: notifications.userId });
    if (told.length) await emit(tx, s, "inbox", undefined, [...new Set(told.map((n) => n.userId))]);
  }

  /** Removes a deleted thing's links, notifications, shares, mutes, and places among favourites and in people's days. */
  async function forget(tx: Tx, kind: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    await tx.delete(links).where(or(and(eq(links.fromKind, kind), inArray(links.fromId, ids)), and(eq(links.toKind, kind), inArray(links.toId, ids))));
    await tx.delete(notifications).where(and(eq(notifications.kind, kind), inArray(notifications.entityId, ids)));
    await tx.delete(mutes).where(and(eq(mutes.kind, kind), inArray(mutes.entityId, ids)));
    await tx.delete(favourites).where(and(eq(favourites.kind, kind), inArray(favourites.entityId, ids)));
    // A deleted message keeps its place, so what people did with it has to go by itself.
    if (kind === "message") for (const t of [messagePins, savedMessages, messageReminders]) await tx.delete(t).where(inArray(t.messageId, ids));
    if (kind === "task" || kind === "event") await tx.delete(dayPlans).where(and(eq(dayPlans.kind, kind), inArray(dayPlans.entityId, ids)));
    await unshareAll(tx, kind, ids);
  }

  async function log(tx: Tx, s: Session, about: Pointer, type: string, detail: { from?: string | null; to?: string | null } = {}): Promise<void> {
    await tx.insert(activity).values({ id: newId("act"), workspaceId: s.workspaceId, kind: about.kind, entityId: about.id, at: new Date(), actorId: s.user.id, type, detail });
  }

  async function nextNumber(tx: Tx, s: Session, name: string): Promise<number> {
    const [row] = await tx
      .insert(counters)
      .values({ workspaceId: s.workspaceId, name, value: 1 })
      .onConflictDoUpdate({ target: [counters.workspaceId, counters.name], set: { value: sql`${counters.value} + 1` } })
      .returning();
    return row!.value;
  }

  return {
    db,
    auth,
    allow,
    isAdmin,
    members,
    nameOf,
    mustBeMember,
    canStill,
    emit,
    resolve,
    mustSee,
    read,
    /** Whose a thing is, null if it's everyone's, or undefined if its kind can't be shared. */
    ownerOf: async (tx: Tx, s: Session, p: Pointer): Promise<string | null | undefined> => providers.get(p.kind)?.owner?.(tx, s, p.id),
    /** Whose a thing or what it's a part of is, and everyone who can see it, or null if everybody can. */
    async closedTo(tx: Tx, s: Session, p: Pointer): Promise<{ ownerId: string; audience: string[] } | null> {
      const whole = (await providers.get(p.kind)?.partOf?.(tx, s, p.id)) ?? p;
      const ownerId = await providers.get(whole.kind)?.owner?.(tx, s, whole.id);
      return ownerId ? { ownerId, audience: [ownerId, ...(await shareAudience(tx, whole.kind, whole.id))] } : null;
    },
    sharedWith,
    shareAudience,
    sharedOnes,
    unshareAll,
    notify,
    rulesOf,
    recordText,
    linkSource,
    linked,
    linkedToAny,
    linksOf,
    current,
    tellFavourites,
    hush,
    forget,
    log,
    nextNumber,
    register(p: EntityProvider) {
      if (providers.has(p.kind)) throw new Error(`Entity kind "${p.kind}" is already registered.`);
      providers.set(p.kind, p);
    },

    /** Things matching `q` across every app, plus people. */
    async search(session: Session | null, q: string, limit = 6): Promise<EntityRef[]> {
      const s = allow(session, "viewer");
      const text = q.trim().slice(0, 200);
      const people = members(s)
        .filter((m) => m.user.name.toLowerCase().includes(text.toLowerCase()))
        .slice(0, limit)
        .map((m): EntityRef => ({ kind: "user", id: m.user.id, title: m.user.name, detail: m.user.email, href: `/chat/with/${m.user.id}` }));
      const found = await Promise.all([...providers.values()].map((p) => p.search?.(s, text, limit) ?? []));
      return [...people, ...found.flat()];
    },
  };
}

export type Core = ReturnType<typeof createCore>;
export type { SQL };
