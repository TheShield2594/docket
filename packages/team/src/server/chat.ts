/**
 * Channels, direct messages and threads. Public channels are open to the whole
 * workspace; private channels and direct messages only to the people in them.
 * Every member can take part, whatever their role elsewhere.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, desc, eq, exists, gt, ilike, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { isEmoji, LIMITS, MAX_REACTIONS, type EntityRef } from "../model";
import { findGroups, outsideText, plainText } from "../text/index";
import { like, optional, required, says, TeamError, type Core, type Tx } from "./core";
import { calls, channelMembers, channels, links, messagePins, messageReminders, messages, notifications, reactions, savedMessages, threadFollows, type ChannelRow, type MessageRow } from "./db/schema";
import { onlineIn } from "./presence";

export const MESSAGE_PAGE = 50;
/** With more people than this in a channel, nobody is told who is typing. */
const TYPING_PEOPLE = 100;
/** Replies shown under a message before the rest fold into the thread. */
export const INLINE_REPLIES = 2;

export interface ChannelView extends ChannelRow {
  /** What this person sees it called. */
  label: string;
  memberIds: string[];
  joined: boolean;
  /** Whether this person may rename and archive it. */
  canManage: boolean;
  /** Who archived it, if it is. */
  archivedByName: string | null;
  /** Up to when this person has read it. Null when they're not in it. */
  readAt: Date | null;
  unread: number;
  /** Whether a call is under way there. */
  calling: boolean;
}
export interface MessageView extends MessageRow {
  authorName: string;
  authorPicture: string | undefined;
  mine: boolean;
  reactions: { emoji: string; count: number; mine: boolean; names: string[] }[];
  replyCount: number;
  replies: MessageView[];
  /** The replies after those, which aren't shown in place. */
  laterReplies: Pick<MessageView, "id" | "mine" | "deletedAt" | "createdAt">[];
  /** When someone last reacted to it. */
  reactedAt: Date | null;
  /** Tasks made from it. */
  tasks: EntityRef[];
  /** Who pinned it for the channel, if anyone did. */
  pinnedBy: string | null;
  /** Kept by this person, for themselves. */
  saved: boolean;
  /** When this person is reminded of it. */
  remindAt: Date | null;
}

export function createChat(core: Core) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That conversation doesn't exist, or you're not in it.");
  const isMember = (s: Session) => exists(db.select({ x: sql`1` }).from(channelMembers).where(and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, s.user.id))));
  const visible = (s: Session) => and(eq(channels.workspaceId, s.workspaceId), or(eq(channels.type, "public"), isMember(s)));

  function label(s: Session, c: ChannelRow): string {
    if (c.type !== "dm") return c.name;
    const others = c.dmKey!.split(",").filter((id) => id !== s.user.id);
    return others.length ? others.map((id) => core.nameOf(s, id)).join(", ") : `${s.user.name} (you)`;
  }
  /** Guests aren't members, so their name is kept with what they say, and says what they are. */
  const authorOf = (s: Session, m: MessageRow): string => (m.guestName ? `${m.guestName} (guest)` : core.nameOf(s, m.authorId)!);
  const hash = (s: Session, c: ChannelRow) => (c.type === "dm" ? label(s, c) : `#${c.name}`);

  core.register({
    kind: "channel",
    resolve: async (tx, s, ids) => (await tx.select().from(channels).where(and(visible(s), inArray(channels.id, ids)))).map((c): EntityRef => ({ kind: "channel", id: c.id, title: hash(s, c), detail: c.type === "dm" ? "Direct message" : "Channel", isPrivate: c.type !== "public", href: `/chat/${c.id}` })),
    search: async (s, q, limit) =>
      (await db.select().from(channels).where(and(visible(s), ne(channels.type, "dm"), ilike(channels.name, like(q.replace(/^#/, ""))))).orderBy(asc(channels.name)).limit(limit)).map(
        (c): EntityRef => ({ kind: "channel", id: c.id, title: `#${c.name}`, detail: c.topic || "Channel", isPrivate: c.type !== "public", href: `/chat/${c.id}` }),
      ),
    async read(tx, s, id) {
      const [c] = await tx.select().from(channels).where(and(eq(channels.id, id), visible(s)));
      if (!c) return null;
      const said = await tx.select().from(messages).where(and(eq(messages.channelId, id), isNull(messages.deletedAt))).orderBy(desc(messages.createdAt), desc(messages.id)).limit(MESSAGE_PAGE);
      return { text: [`The newest messages in ${hash(s, c)}, oldest first:`, ...said.reverse().map((m) => `[${m.createdAt.toISOString()}] ${authorOf(s, m)}: ${outsideText(m.body)}`)].join("\n") };
    },
  });
  const messageRef = (s: Session) => (r: { m: MessageRow; c: ChannelRow }): EntityRef => ({
    kind: "message",
    id: r.m.id,
    title: plainText(r.m.body, 90),
    detail: `${authorOf(s, r.m)} in ${hash(s, r.c)}`,
    isPrivate: r.c.type !== "public",
    href: `/chat/${r.c.id}?thread=${r.m.parentId ?? r.m.id}&at=${r.m.id}`,
  });
  const findMessages = (tx: Tx) => tx.select({ m: messages, c: channels }).from(messages).innerJoin(channels, eq(channels.id, messages.channelId));
  core.register({
    kind: "message",
    resolve: async (tx, s, ids) => (await findMessages(tx).where(and(visible(s), isNull(messages.deletedAt), inArray(messages.id, ids)))).map(messageRef(s)),
    search: async (s, q, limit) => (q ? (await findMessages(db).where(and(visible(s), eq(messages.workspaceId, s.workspaceId), isNull(messages.deletedAt), says(messages.body, q))).orderBy(desc(messages.createdAt)).limit(limit)).map(messageRef(s)) : []),
    async read(tx, s, id) {
      const [r] = await findMessages(tx).where(and(eq(messages.id, id), visible(s), isNull(messages.deletedAt)));
      if (!r) return null;
      const by = `${authorOf(s, r.m)} in ${hash(s, r.c)}`;
      const replies = r.m.parentId ? [] : (await tx.select().from(messages).where(and(eq(messages.parentId, id), isNull(messages.deletedAt))).orderBy(desc(messages.createdAt), desc(messages.id)).limit(MESSAGE_PAGE)).reverse();
      return { text: [`${by}: ${outsideText(r.m.body)}`, ...replies.map((m) => `[${m.createdAt.toISOString()}] ${authorOf(s, m)} replied: ${outsideText(m.body)}`)].join("\n"), quote: { by, text: r.m.body } };
    },
  });

  const membersOf = async (tx: Tx, channelId: string) => (await tx.select({ id: channelMembers.userId }).from(channelMembers).where(eq(channelMembers.channelId, channelId))).map((m) => m.id);
  const audience = async (tx: Tx, c: ChannelRow) => (c.type === "public" ? undefined : await membersOf(tx, c.id));

  async function mustSee(tx: Tx, s: Session, id: string): Promise<ChannelRow> {
    const [c] = await tx.select().from(channels).where(and(eq(channels.id, id), visible(s)));
    if (!c) throw notFound();
    return c;
  }
  /** Archived channels are only for reading. Held until the change is done, so it can't be archived meanwhile. */
  async function mustBeOpen(tx: Tx, id: string): Promise<void> {
    const [c] = await tx.select().from(channels).where(eq(channels.id, id)).for("share");
    if (!c) throw notFound();
    if (c.archivedAt) throw new TeamError("invalid", `#${c.name} is archived, so nothing new can be said in it.`);
  }
  /** Whoever made a channel looks after it, and admins. */
  const manages = (s: Session, c: ChannelRow): boolean => c.type !== "dm" && (core.isAdmin(s) || (c.createdBy === s.user.id && core.canStill(s.workspaceId, s.user.id, "editor")));
  async function mustManage(tx: Tx, s: Session, id: string): Promise<ChannelRow> {
    await mustSee(tx, s, id);
    const [c] = await tx.select().from(channels).where(eq(channels.id, id)).for("update");
    if (!manages(s, c!)) throw new TeamError("invalid", "Only whoever made this channel can do that, and admins.");
    return c!;
  }
  async function join(tx: Tx, channelId: string, userIds: string[]) {
    if (userIds.length) await tx.insert(channelMembers).values(userIds.map((userId) => ({ channelId, userId, lastReadAt: new Date() }))).onConflictDoNothing();
  }
  /** A message to do something with, held until the change is done. */
  async function mustFind(tx: Tx, s: Session, id: string) {
    const [r] = await findMessages(tx).where(and(eq(messages.id, id), visible(s), isNull(messages.deletedAt))).for("update", { of: messages });
    if (!r) throw new TeamError("not_found", "That message doesn't exist.");
    return r;
  }

  /** Fills in authors and reactions. */
  async function views(s: Session, rows: MessageRow[]): Promise<MessageView[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const mine = <T extends typeof savedMessages | typeof messageReminders>(t: T) => and(eq(t.userId, s.user.id), inArray(t.messageId, ids));
    const [all, made, pins, saved, reminders] = await Promise.all([
      db.select().from(reactions).where(inArray(reactions.messageId, ids)).orderBy(asc(reactions.createdAt)),
      db.select().from(links).where(and(eq(links.workspaceId, s.workspaceId), eq(links.toKind, "message"), inArray(links.toId, ids), eq(links.fromKind, "task"), eq(links.source, "source"))).orderBy(asc(links.createdAt)),
      db.select().from(messagePins).where(inArray(messagePins.messageId, ids)),
      db.select().from(savedMessages).where(mine(savedMessages)),
      db.select().from(messageReminders).where(mine(messageReminders)),
    ]);
    const pinned = new Map(pins.map((p) => [p.messageId, p.pinnedBy]));
    const kept = new Set(saved.map((x) => x.messageId));
    const due = new Map(reminders.map((x) => [x.messageId, x.remindAt]));
    const tasks = await core.resolve(s, made.map((l) => ({ kind: "task", id: l.fromId })));
    return rows.map((m) => {
      const by = new Map<string, string[]>();
      for (const r of all) if (r.messageId === m.id) by.set(r.emoji, [...(by.get(r.emoji) ?? []), r.userId]);
      return {
        ...m,
        authorName: authorOf(s, m),
        authorPicture: m.guestName ? undefined : core.members(s).find((x) => x.user.id === m.authorId)?.user.picture,
        mine: m.authorId === s.user.id,
        reactions: [...by].map(([emoji, ids]) => ({ emoji, count: ids.length, mine: ids.includes(s.user.id), names: ids.map((id) => core.nameOf(s, id)!) })),
        replyCount: 0,
        replies: [],
        laterReplies: [],
        reactedAt: all.filter((r) => r.messageId === m.id).at(-1)?.createdAt ?? null,
        tasks: made.flatMap((l) => (l.toId === m.id ? (tasks.get(`task:${l.fromId}`) ?? []) : [])),
        pinnedBy: core.nameOf(s, pinned.get(m.id) ?? null),
        saved: kept.has(m.id),
        remindAt: due.get(m.id) ?? null,
      };
    });
  }

  const cleanName = (name: string) => {
    const clean = required(name, "The channel name", 60).toLowerCase().replace(/^#/, "").replace(/\s+/g, "-");
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(clean)) throw new TeamError("invalid", "Use letters, numbers and dashes for the channel name.");
    return clean;
  };

  /** Who hears of replies in a thread: whoever has written in it or follows it, without those who've stopped following it. */
  async function followers(tx: Tx, root: MessageRow): Promise<Set<string>> {
    const [wrote, said] = await Promise.all([
      tx.selectDistinct({ id: messages.authorId }).from(messages).where(and(eq(messages.parentId, root.id), isNull(messages.deletedAt))),
      tx.select().from(threadFollows).where(eq(threadFollows.messageId, root.id)),
    ]);
    const who = new Set([root.authorId, ...wrote.map((w) => w.id)]);
    for (const f of said) who[f.following ? "add" : "delete"](f.userId);
    return who;
  }

  /** Replies that count as unread: all of them in direct messages, and elsewhere those in threads this person hears about, as `followers` has it. */
  const heard = (s: Session) =>
    or(
      eq(channels.type, "dm"),
      and(
        sql`not exists (select 1 from ${threadFollows} as f where f.message_id = ${messages.parentId} and f.user_id = ${s.user.id} and not f.following)`,
        or(
          sql`exists (select 1 from ${threadFollows} as f where f.message_id = ${messages.parentId} and f.user_id = ${s.user.id})`,
          sql`exists (select 1 from ${messages} as root where root.id = ${messages.parentId} and root.author_id = ${s.user.id})`,
          sql`exists (select 1 from ${messages} as own where own.parent_id = ${messages.parentId} and own.author_id = ${s.user.id} and own.deleted_at is null)`,
        ),
      ),
    );

  /** Posts a message as part of a larger change. */
  async function postIn(tx: Tx, s: Session, channelId: string, body: string, parentId?: string, /** Tells nobody by itself: whoever asks does that. */ quiet = false): Promise<MessageRow> {
    const text = required(body, "The message", LIMITS.body);
    const c = await mustSee(tx, s, channelId);
    await mustBeOpen(tx, c.id);
    let root: MessageRow | undefined;
    if (parentId) {
      [root] = await tx.select().from(messages).where(and(eq(messages.id, parentId), eq(messages.channelId, c.id)));
      if (!root) throw new TeamError("not_found", "The message you're replying to doesn't exist.");
      if (root.parentId) [root] = await tx.select().from(messages).where(eq(messages.id, root.parentId));
    }
    await join(tx, c.id, [s.user.id]);
    const [row] = await tx.insert(messages).values({ id: newId("msg"), workspaceId: s.workspaceId, channelId: c.id, parentId: root?.id ?? null, authorId: s.user.id, body: text, createdAt: new Date() }).returning();
    const about = { kind: "message", id: row!.id };
    const told = new Set(await core.recordText(tx, s, about, text));
    // The first message of a thread can call everyone. A reply is for those in the thread.
    const groups = quiet || root || c.type === "dm" ? [] : findGroups(text);
    if (groups.length) {
      const online = groups.includes("channel") ? null : new Set(await onlineIn(tx, s.workspaceId));
      for (const id of await membersOf(tx, c.id)) if (!told.has(id) && (!online || online.has(id))) await core.notify(tx, s, id, "mention", about, text);
    }
    if (quiet) {
      // Said some other way.
    } else if (c.type === "dm") {
      for (const id of await membersOf(tx, c.id)) if (!told.has(id)) await core.notify(tx, s, id, "dm", { kind: "channel", id: c.id }, text);
    } else if (root) {
      // Writing in a thread is following it again.
      await tx.delete(threadFollows).where(and(eq(threadFollows.messageId, root.id), eq(threadFollows.userId, s.user.id)));
      for (const id of await followers(tx, root)) if (!told.has(id)) await core.notify(tx, s, id, "reply", { kind: "message", id: root.id }, text);
    }
    await core.emit(tx, s, "chat", c.id, await audience(tx, c));
    return row!;
  }

  /** After a reaction is taken back: what its message's author was told about it goes, or says who else reacted. */
  async function unreact(tx: Tx, s: Session, m: MessageRow): Promise<void> {
    const about = and(eq(notifications.workspaceId, m.workspaceId), eq(notifications.userId, m.authorId), eq(notifications.type, "reaction"), eq(notifications.kind, "message"), eq(notifications.entityId, m.id), eq(notifications.actorId, s.user.id), isNull(notifications.readAt), isNull(notifications.doneAt));
    const [left] = await tx.select().from(reactions).where(and(eq(reactions.messageId, m.id), ne(reactions.userId, m.authorId))).orderBy(desc(reactions.createdAt)).limit(1);
    const changed = left
      ? await tx.update(notifications).set({ actorId: left.userId, excerpt: plainText(`${left.emoji} ${m.body}`) }).where(about).returning({ id: notifications.id })
      : await tx.delete(notifications).where(about).returning({ id: notifications.id });
    if (changed.length) await core.emit(tx, s, "inbox", undefined, [m.authorId]);
  }

  const service = {
    /** Every conversation this person can see, and how to read all of one. */
    async everything(session: Session | null): Promise<{ name: string; direct: boolean; read: () => Promise<{ at: Date; by: string; body: string; isReply: boolean }[]> }[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(channels).where(visible(s)).orderBy(asc(channels.name), asc(channels.id));
      return rows.map((c) => ({
        name: label(s, c),
        direct: c.type === "dm",
        read: async () => (await db.select({ m: messages }).from(messages).innerJoin(channels, eq(channels.id, messages.channelId)).where(and(visible(s), eq(messages.channelId, c.id), isNull(messages.deletedAt))).orderBy(asc(messages.createdAt), asc(messages.id))).map(({ m }) => ({ at: m.createdAt, by: authorOf(s, m), body: m.body, isReply: m.parentId !== null })),
      }));
    },

    async channels(session: Session | null): Promise<ChannelView[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(channels).where(visible(s)).orderBy(asc(channels.name), asc(channels.createdAt));
      if (!rows.length) return [];
      const ids = rows.map((c) => c.id);
      const [people, unread, live] = await Promise.all([
        db.select().from(channelMembers).where(inArray(channelMembers.channelId, ids)),
        db
          .select({ id: messages.channelId, n: count() })
          .from(messages)
          .innerJoin(channelMembers, and(eq(channelMembers.channelId, messages.channelId), eq(channelMembers.userId, s.user.id)))
          .innerJoin(channels, eq(channels.id, messages.channelId))
          .where(and(inArray(messages.channelId, ids), or(isNull(messages.parentId), heard(s)), isNull(messages.deletedAt), ne(messages.authorId, s.user.id), sql`${messages.createdAt} > ${channelMembers.lastReadAt}`))
          .groupBy(messages.channelId),
        db.select({ id: calls.id }).from(calls).where(inArray(calls.id, ids)),
      ]);
      const calling = new Set(live.map((c) => c.id));
      const counts = new Map(unread.map((u) => [u.id, u.n]));
      return rows.map((c) => {
        const memberIds = people.filter((p) => p.channelId === c.id).map((p) => p.userId);
        return { ...c, label: label(s, c), memberIds, joined: memberIds.includes(s.user.id), readAt: people.find((p) => p.channelId === c.id && p.userId === s.user.id)?.lastReadAt ?? null, canManage: manages(s, c), archivedByName: core.nameOf(s, c.archivedBy), unread: c.archivedAt ? 0 : (counts.get(c.id) ?? 0), calling: calling.has(c.id) };
      });
    },

    async createChannel(session: Session | null, input: { name: string; topic?: string; isPrivate?: boolean; memberIds?: string[] }): Promise<ChannelRow> {
      const s = core.allow(session, "editor");
      const name = cleanName(input.name);
      const invited = [...new Set(input.memberIds ?? [])].filter((id) => id !== s.user.id);
      for (const id of invited) core.mustBeMember(s, id);
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(channels)
          .values({ id: newId("chn"), workspaceId: s.workspaceId, type: input.isPrivate ? "private" : "public", name, topic: optional(input.topic, "The topic", 200), createdBy: s.user.id })
          .onConflictDoNothing()
          .returning();
        // Says so even when the existing one is private: names are shared, contents aren't.
        if (!row) throw new TeamError("conflict", `The name #${name} is already taken (archived channels keep theirs).`);
        await join(tx, row.id, [s.user.id, ...invited]);
        for (const id of invited) await core.notify(tx, s, id, "invited", { kind: "channel", id: row.id }, `Added you to #${name}`);
        await core.emit(tx, s, "chat", row.id, await audience(tx, row));
        return row;
      });
    },

    /** Changes what a channel is called and is for. A new name is announced in it. */
    async updateChannel(session: Session | null, channelId: string, input: { name: string; topic: string }): Promise<void> {
      const s = core.allow(session, "viewer");
      const name = cleanName(input.name);
      const topic = optional(input.topic, "The topic", 200);
      await db.transaction(async (tx) => {
        const c = await mustManage(tx, s, channelId);
        await mustBeOpen(tx, c.id);
        if (name !== c.name) {
          const [taken] = await tx.select({ id: channels.id }).from(channels).where(and(eq(channels.workspaceId, s.workspaceId), ne(channels.type, "dm"), eq(channels.name, name)));
          if (taken) throw new TeamError("conflict", `The name #${name} is already taken (archived channels keep theirs).`);
        }
        await tx.update(channels).set({ name, topic }).where(eq(channels.id, c.id));
        if (name !== c.name) await postIn(tx, s, c.id, `Renamed this channel from #${c.name} to #${name}.`, undefined, true);
        else await core.emit(tx, s, "chat", c.id, await audience(tx, c));
      });
    },

    /** Puts a channel away: everything in it stays, to read and to find. Or takes it out again. */
    async archive(session: Session | null, channelId: string, on: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const c = await mustManage(tx, s, channelId);
        if (!!c.archivedAt === on) return;
        if (on) await postIn(tx, s, c.id, "Archived this channel.", undefined, true);
        await tx.update(channels).set(on ? { archivedAt: new Date(), archivedBy: s.user.id } : { archivedAt: null, archivedBy: null }).where(eq(channels.id, c.id));
        if (!on) await postIn(tx, s, c.id, "Took this channel out of the archive.", undefined, true);
      });
    },

    /** The direct conversation between this person and `userIds`, started if it's new. */
    async openDm(session: Session | null, userIds: string[]): Promise<ChannelRow> {
      const s = core.allow(session, "viewer");
      const everyone = [...new Set([s.user.id, ...userIds])].sort();
      for (const id of everyone) core.mustBeMember(s, id);
      if (everyone.length > 9) throw new TeamError("invalid", "A direct message can have up to nine people. Make a private channel instead.");
      const dmKey = everyone.join(",");
      return db.transaction(async (tx) => {
        await tx.insert(channels).values({ id: newId("chn"), workspaceId: s.workspaceId, type: "dm", dmKey, createdBy: s.user.id }).onConflictDoNothing();
        const [row] = await tx.select().from(channels).where(and(eq(channels.workspaceId, s.workspaceId), eq(channels.dmKey, dmKey)));
        await join(tx, row!.id, everyone);
        return row!;
      });
    },

    async addMembers(session: Session | null, channelId: string, userIds: string[]): Promise<void> {
      const s = core.allow(session, "viewer");
      for (const id of userIds) core.mustBeMember(s, id);
      await db.transaction(async (tx) => {
        const c = await mustSee(tx, s, channelId);
        if (c.type === "dm") throw new TeamError("invalid", "Start a new direct message to include more people.");
        await join(tx, c.id, userIds);
        for (const id of userIds) await core.notify(tx, s, id, "invited", { kind: "channel", id: c.id }, `Added you to #${c.name}`);
        await core.emit(tx, s, "chat", c.id, await audience(tx, c));
      });
    },

    /** Leaving a private channel means losing sight of it until someone adds you back. */
    async leave(session: Session | null, channelId: string): Promise<void> {
      const s = core.allow(session, "viewer");
      const c = await mustSee(db, s, channelId);
      if (c.type === "dm") throw new TeamError("invalid", "You can't leave a direct message.");
      await db.delete(channelMembers).where(and(eq(channelMembers.channelId, c.id), eq(channelMembers.userId, s.user.id)));
      await core.emit(db, s, "chat", c.id, [s.user.id, ...(await membersOf(db, c.id))]);
    },

    /**
     * The newest messages (oldest first), each with its first replies. `before` is a message ID, for older ones, and `around`
     * one to show with what was said before and after it. `newer` says whether more was said since the last of these.
     * `latest` (`latestMine` if this person said it) is the last thing said in the channel by the time they were read, in a thread or not, for marking it read up to there.
     */
    async messages(session: Session | null, channelId: string, before?: string, around?: string): Promise<{ messages: MessageView[]; more: boolean; newer: boolean; latest: string | undefined; latestMine: boolean }> {
      const s = core.allow(session, "viewer");
      await mustSee(db, s, channelId);
      // First, so that nothing said after this was read counts as seen.
      const [last] = await db.select({ id: messages.id, by: messages.authorId }).from(messages).where(eq(messages.channelId, channelId)).orderBy(desc(messages.createdAt), desc(messages.id)).limit(1);
      const [edge] = before || around ? await db.select().from(messages).where(and(eq(messages.id, (around ?? before)!), eq(messages.channelId, channelId), isNull(messages.parentId))) : [];
      const here = and(eq(messages.channelId, channelId), isNull(messages.parentId));
      const older = edge ? or(lt(messages.createdAt, edge.createdAt), and(eq(messages.createdAt, edge.createdAt), lt(messages.id, edge.id))) : undefined;
      const later = edge ? or(gt(messages.createdAt, edge.createdAt), and(eq(messages.createdAt, edge.createdAt), gt(messages.id, edge.id))) : undefined;
      const middle = around && edge;
      const back = middle ? MESSAGE_PAGE / 2 : MESSAGE_PAGE;
      const rows = await db.select().from(messages).where(and(here, older)).orderBy(desc(messages.createdAt), desc(messages.id)).limit(back + 1);
      const after = edge ? await db.select().from(messages).where(and(here, later)).orderBy(asc(messages.createdAt), asc(messages.id)).limit(middle ? back + 1 : 1) : [];
      const page = [...rows.slice(0, back).reverse(), ...(middle ? [edge, ...after.slice(0, back)] : [])];
      const replyRows = page.length ? await db.select().from(messages).where(and(inArray(messages.parentId, page.map((m) => m.id)), isNull(messages.deletedAt))).orderBy(asc(messages.createdAt), asc(messages.id)) : [];
      const byParent = new Map<string, MessageRow[]>();
      for (const r of replyRows) byParent.set(r.parentId!, [...(byParent.get(r.parentId!) ?? []), r]);
      const inline = [...byParent.values()].flatMap((r) => r.slice(0, INLINE_REPLIES));
      const viewed = new Map((await views(s, [...page, ...inline])).map((v) => [v.id, v]));
      const out = page
        .map((m) => ({ ...viewed.get(m.id)!, replyCount: byParent.get(m.id)?.length ?? 0, replies: (byParent.get(m.id) ?? []).slice(0, INLINE_REPLIES).map((r) => viewed.get(r.id)!), laterReplies: (byParent.get(m.id) ?? []).slice(INLINE_REPLIES).map((r) => ({ id: r.id, mine: r.authorId === s.user.id, deletedAt: r.deletedAt, createdAt: r.createdAt })) }))
        .filter((m) => !m.deletedAt || m.replyCount);
      return { messages: out, more: rows.length > back, newer: middle ? after.length > back : !!edge, latest: last?.id, latestMine: last?.by === s.user.id };
    },

    async thread(session: Session | null, channelId: string, messageId: string): Promise<{ root: MessageView; replies: MessageView[]; following: boolean }> {
      const s = core.allow(session, "viewer");
      await mustSee(db, s, channelId);
      const rows = await db
        .select()
        .from(messages)
        .where(and(eq(messages.channelId, channelId), or(eq(messages.id, messageId), and(eq(messages.parentId, messageId), isNull(messages.deletedAt)))))
        .orderBy(asc(messages.createdAt), asc(messages.id));
      const all = await views(s, rows);
      const root = all.find((m) => m.id === messageId);
      if (!root) throw new TeamError("not_found", "That message doesn't exist.");
      const replies = all.filter((m) => m !== root);
      return { root: { ...root, replyCount: replies.length }, replies, following: (await followers(db, root)).has(s.user.id) };
    },

    /** Where a message is: the thread it's in, or the message itself. Null once it's gone. */
    async place(session: Session | null, channelId: string, messageId: string): Promise<{ root: string; isReply: boolean } | null> {
      const s = core.allow(session, "viewer");
      const [r] = await findMessages(db).where(and(visible(s), eq(channels.id, channelId), eq(messages.id, messageId), isNull(messages.deletedAt)));
      return r ? { root: r.m.parentId ?? r.m.id, isReply: !!r.m.parentId } : null;
    },

    /** The conversation a message is in, and the start of its thread, if this person can see it. */
    async whereIs(session: Session | null, messageId: string): Promise<{ channelId: string; root: string } | null> {
      const s = core.allow(session, "viewer");
      const [r] = await findMessages(db).where(and(visible(s), eq(messages.workspaceId, s.workspaceId), eq(messages.id, messageId), isNull(messages.deletedAt)));
      return r ? { channelId: r.c.id, root: r.m.parentId ?? r.m.id } : null;
    },

    /** Hears of replies in a thread from now on, or no longer. */
    async follow(session: Session | null, messageId: string, on: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        // The first message may have been deleted, with the thread still going.
        const [r] = await findMessages(tx).where(and(eq(messages.id, messageId), visible(s), isNull(messages.parentId)));
        if (!r) throw new TeamError("not_found", "That thread doesn't exist.");
        await tx.insert(threadFollows).values({ messageId, userId: s.user.id, following: on }).onConflictDoUpdate({ target: [threadFollows.userId, threadFollows.messageId], set: { following: on } });
        await core.emit(tx, s, "chat", r.c.id, [s.user.id]);
      });
    },

    async post(session: Session | null, channelId: string, body: string, parentId?: string): Promise<MessageRow> {
      const s = core.allow(session, "viewer");
      return db.transaction((tx) => postIn(tx, s, channelId, body, parentId));
    },

    async edit(session: Session | null, messageId: string, body: string): Promise<void> {
      const s = core.allow(session, "viewer");
      const text = required(body, "The message", LIMITS.body);
      await db.transaction(async (tx) => {
        const { m, c } = await mustFind(tx, s, messageId);
        if (m.authorId !== s.user.id) throw new TeamError("invalid", "Only the person who wrote a message can change it.");
        await mustBeOpen(tx, c.id);
        await tx.update(messages).set({ body: text, editedAt: new Date() }).where(eq(messages.id, m.id));
        await core.recordText(tx, s, { kind: "message", id: m.id }, text);
        await core.emit(tx, s, "chat", c.id, await audience(tx, c));
      });
    },

    /** Erases a message's text. Its author can, and admins. */
    async remove(session: Session | null, messageId: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const { m, c } = await mustFind(tx, s, messageId);
        if (m.authorId !== s.user.id) core.allow(s, "admin");
        await tx.update(messages).set({ body: "", deletedAt: new Date() }).where(eq(messages.id, m.id));
        await tx.delete(reactions).where(eq(reactions.messageId, m.id));
        await core.forget(tx, "message", [m.id]);
        await core.emit(tx, s, "chat", c.id, await audience(tx, c));
      });
    },

    /** Shows or hides previews of the links in a message, for everyone. Its author can, and admins. */
    async setPreviews(session: Session | null, messageId: string, on: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const { m, c } = await mustFind(tx, s, messageId);
        if (m.authorId !== s.user.id) core.allow(s, "admin");
        await tx.update(messages).set({ previews: on }).where(eq(messages.id, m.id));
        await core.emit(tx, s, "chat", c.id, await audience(tx, c));
      });
    },

    /** Adds a reaction, or takes it back. */
    async react(session: Session | null, messageId: string, emoji: string): Promise<void> {
      const s = core.allow(session, "viewer");
      if (!isEmoji(emoji)) throw new TeamError("invalid", "A reaction has to be one emoji.");
      await db.transaction(async (tx) => {
        const { m, c } = await mustFind(tx, s, messageId);
        await mustBeOpen(tx, c.id);
        const mine = and(eq(reactions.messageId, m.id), eq(reactions.userId, s.user.id), eq(reactions.emoji, emoji));
        const gone = await tx.delete(reactions).where(mine).returning();
        if (!gone.length) {
          const had = (await tx.selectDistinct({ emoji: reactions.emoji }).from(reactions).where(eq(reactions.messageId, m.id))).map((r) => r.emoji);
          if (had.length >= MAX_REACTIONS && !had.includes(emoji)) throw new TeamError("invalid", `A message can have ${MAX_REACTIONS} different reactions. Use one that's there.`);
          await tx.insert(reactions).values({ messageId: m.id, userId: s.user.id, emoji });
          await core.notify(tx, s, m.authorId, "reaction", { kind: "message", id: m.id }, `${emoji} ${m.body}`);
        } else await unreact(tx, s, m);
        await core.emit(tx, s, "chat", c.id, await audience(tx, c));
      });
    },

    /** Marks a channel read up to a message this person has on screen. True if that changed anything. */
    async markRead(session: Session | null, channelId: string, upTo: string): Promise<boolean> {
      const s = core.allow(session, "viewer");
      const [m] = await db.select().from(messages).where(and(eq(messages.id, upTo), eq(messages.channelId, channelId)));
      if (!m) return false;
      const changed = await db
        .update(channelMembers)
        .set({ lastReadAt: m.createdAt })
        .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, s.user.id), lt(channelMembers.lastReadAt, m.createdAt)))
        .returning();
      return changed.length > 0;
    },

    /** Makes a message someone else wrote, and what came after it, unread again for this person. */
    async markUnread(session: Session | null, messageId: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const { m, c } = await mustFind(tx, s, messageId);
        if (m.authorId === s.user.id) throw new TeamError("invalid", "Your own messages are never unread.");
        const changed = await tx
          .update(channelMembers)
          .set({ lastReadAt: new Date(m.createdAt.getTime() - 1) })
          .where(and(eq(channelMembers.channelId, c.id), eq(channelMembers.userId, s.user.id)))
          .returning();
        if (!changed.length) throw new TeamError("invalid", "Join this channel to keep track of what's unread in it.");
        await core.emit(tx, s, "chat", c.id, [s.user.id]);
      });
    },

    /** Tells the others in a conversation that this person is writing there, or in one of its threads. Nothing is kept. */
    async typing(session: Session | null, channelId: string, threadId?: string): Promise<void> {
      const s = core.allow(session, "viewer");
      const c = await mustSee(db, s, channelId);
      const people = await membersOf(db, c.id);
      const others = people.filter((id) => id !== s.user.id);
      if (!others.length || people.length > TYPING_PEOPLE) return;
      await core.emit(db, s, "chat", c.id, others, JSON.stringify({ typing: s.user.id, name: s.user.name.slice(0, 100), thread: threadId?.slice(0, 64) ?? null }));
    },
  };
  return { service, membersOf, postIn, mustSee, mustBeOpen, label: hash, audience, visible, findMessages, views, mustFind, followers };
}
export type Chat = ReturnType<typeof createChat>;
