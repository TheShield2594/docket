/**
 * People from outside, let into one channel. A guest isn't a member and never has a
 * `Session`, so nothing that asks for one can be reached by them, however it's called.
 * What they can do is what's under "For guests" below, and every query there is about
 * the channel on their own row.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lt, or } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { guestText, outsideText } from "../text/index";
import type { Chat } from "./chat";
import { required, TeamError, type Core, type Tx } from "./core";
import { channels, guests, messages, type GuestRow, type MessageRow } from "./db/schema";

export const GUEST_LIMITS = { perChannel: 30, name: 60, message: 5000, days: 90, page: 50 } as const;

/** A guest, as people in the channel see them. */
export interface GuestView {
  id: string;
  name: string;
  invitedBy: string;
  joined: boolean;
  lastSeenAt: Date | null;
  expiresAt: Date;
  /** Whether they can read what was said before they were invited. */
  seesAll: boolean;
}
export interface GuestSaid {
  id: string;
  by: string;
  mine: boolean;
  /** By a guest, this one or another. */
  guest: boolean;
  /** Empty for a deleted message that has replies. */
  text: string;
  at: string;
  edited: boolean;
  replies: GuestSaid[];
}
export interface GuestPage {
  channel: string;
  topic: string;
  name: string;
  expiresAt: string;
  messages: GuestSaid[];
  more: boolean;
}

const hashOf = (token: string): string => createHash("sha256").update(token).digest("hex");
const newToken = (): string => randomBytes(32).toString("base64url");

export function createGuests(core: Core, chat: Chat) {
  const { db } = core;
  const gone = () => new TeamError("not_found", "You can't open this conversation any more. Ask whoever invited you for a new link.");
  const current = (now: Date) => gt(guests.expiresAt, now);

  /** The guest a browser belongs to, and their channel. The only way in for everything guests do. */
  async function enter(tx: Tx, id: string, secret: string, now = new Date()) {
    const [r] = secret ? await tx.select({ g: guests, c: channels }).from(guests).innerJoin(channels, eq(channels.id, guests.channelId)).where(and(eq(guests.id, id), eq(guests.sessionHash, hashOf(secret)), current(now))) : [];
    if (!r || r.c.type === "dm") throw gone();
    return r;
  }
  const since = (g: GuestRow) => (g.since ? gte(messages.createdAt, g.since) : undefined);

  async function manage(tx: Tx, s: Session, id: string): Promise<GuestRow> {
    const [g] = await tx.select().from(guests).where(and(eq(guests.id, id), eq(guests.workspaceId, s.workspaceId))).for("update");
    if (!g) throw new TeamError("not_found", "That guest isn't here any more.");
    await chat.mustSee(tx, s, g.channelId);
    return g;
  }
  const changed = async (tx: Tx, s: { workspaceId: string }, channelId: string) => {
    const [c] = await tx.select().from(channels).where(eq(channels.id, channelId));
    await core.emit(tx, s, "chat", channelId, await chat.audience(tx, c!));
  };

  return {
    /** Everyone in a channel can see who from outside is reading along. */
    async list(session: Session | null, channelId: string, now = new Date()): Promise<GuestView[]> {
      const s = core.allow(session, "viewer");
      await chat.mustSee(db, s, channelId);
      const rows = await db.select().from(guests).where(and(eq(guests.channelId, channelId), current(now))).orderBy(asc(guests.createdAt));
      return rows.map((g) => ({ id: g.id, name: g.name, invitedBy: core.nameOf(s, g.invitedBy)!, joined: !!g.joinedAt, lastSeenAt: g.lastSeenAt, expiresAt: g.expiresAt, seesAll: !g.since }));
    },

    /** Lets someone in, and returns the token for their link. It's only ever known now, and works once. */
    async invite(session: Session | null, channelId: string, input: { name: string; days: number; seesAll: boolean }): Promise<string> {
      const s = core.allow(session, "editor");
      const name = required(input.name.replace(/\s+/g, " "), "Their name", GUEST_LIMITS.name);
      if (!Number.isInteger(input.days) || input.days < 1 || input.days > GUEST_LIMITS.days) throw new TeamError("invalid", `Choose 1 to ${GUEST_LIMITS.days} days.`);
      return db.transaction(async (tx) => {
        const c = await chat.mustSee(tx, s, channelId);
        if (c.type === "dm") throw new TeamError("invalid", "Guests can only join a channel.");
        const now = new Date();
        const [n] = await tx.select({ n: count() }).from(guests).where(and(eq(guests.channelId, c.id), current(now)));
        if (n!.n >= GUEST_LIMITS.perChannel) throw new TeamError("invalid", `A channel can have ${GUEST_LIMITS.perChannel} guests.`);
        const token = newToken();
        await tx.insert(guests).values({ id: newId("gst"), workspaceId: s.workspaceId, channelId: c.id, name, inviteHash: hashOf(token), since: input.seesAll ? null : now, invitedBy: s.user.id, createdAt: now, expiresAt: new Date(now.getTime() + input.days * 86_400_000) });
        await changed(tx, s, c.id);
        return token;
      });
    },

    /** A new link for someone who lost theirs, or has a new device. The old one, and any browser it's open in, stop working. */
    async renew(session: Session | null, id: string): Promise<string> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const g = await manage(tx, s, id);
        const token = newToken();
        await tx.update(guests).set({ inviteHash: hashOf(token), sessionHash: null, joinedAt: null }).where(eq(guests.id, g.id));
        await changed(tx, s, g.channelId);
        return token;
      });
    },

    /** Ends a guest's access at once. What they said stays. */
    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const g = await manage(tx, s, id);
        await tx.delete(guests).where(eq(guests.id, g.id));
        await changed(tx, s, g.channelId);
      });
    },

    /** Forgets guests whose time is up. */
    async tidy(now = new Date()): Promise<void> {
      await db.delete(guests).where(lt(guests.expiresAt, now));
    },

    /* ---- For guests, without a session ---- */

    /** Who a link is for, before it's used. */
    async invitation(token: string, now = new Date()): Promise<{ name: string; channel: string } | null> {
      const [r] = await db.select({ name: guests.name, channel: channels.name }).from(guests).innerJoin(channels, eq(channels.id, guests.channelId)).where(and(eq(guests.inviteHash, hashOf(token)), current(now)));
      return r ?? null;
    },

    /** Swaps a link for what the guest's browser keeps. The link stops working. */
    async join(token: string, now = new Date()): Promise<{ id: string; secret: string; expiresAt: Date }> {
      const secret = newToken();
      const [g] = await db.update(guests).set({ inviteHash: null, sessionHash: hashOf(secret), joinedAt: now, lastSeenAt: now }).where(and(eq(guests.inviteHash, hashOf(token)), current(now))).returning();
      if (!g) throw new TeamError("not_found", "This link has been used already, or its time is up. Ask whoever sent it for a new one.");
      await changed(db, g, g.channelId);
      return { id: g.id, secret, expiresAt: g.expiresAt };
    },

    /** Where a guest's page listens for changes. Asked again and again, so it ends when their access does. */
    async where(id: string, secret: string): Promise<{ workspaceId: string; channelId: string }> {
      const { g } = await enter(db, id, secret);
      return { workspaceId: g.workspaceId, channelId: g.channelId };
    },

    /** The channel as a guest may read it. `before` is a message's ID, for older ones. */
    async read(id: string, secret: string, before?: string): Promise<GuestPage> {
      const { g, c } = await enter(db, id, secret);
      const here = and(eq(messages.channelId, g.channelId), since(g));
      const [edge] = before ? await db.select().from(messages).where(and(here, eq(messages.id, before))) : [];
      const older = edge ? or(lt(messages.createdAt, edge.createdAt), and(eq(messages.createdAt, edge.createdAt), lt(messages.id, edge.id))) : undefined;
      const rows = await db.select().from(messages).where(and(here, isNull(messages.parentId), older)).orderBy(desc(messages.createdAt), desc(messages.id)).limit(GUEST_LIMITS.page + 1);
      const page = rows.slice(0, GUEST_LIMITS.page).reverse();
      const replies = page.length ? await db.select().from(messages).where(and(here, inArray(messages.parentId, page.map((m) => m.id)), isNull(messages.deletedAt))).orderBy(asc(messages.createdAt), asc(messages.id)) : [];
      const names = new Map(core.members({ workspaceId: g.workspaceId } as Session).map((m) => [m.user.id, m.user.name]));
      const say = (m: MessageRow, under: MessageRow[] = []): GuestSaid => ({
        id: m.id,
        by: m.guestName ?? names.get(m.authorId) ?? "Former member",
        mine: m.authorId === g.id,
        guest: !!m.guestName,
        text: m.deletedAt ? "" : guestText(m.body),
        at: m.createdAt.toISOString(),
        edited: !!m.editedAt,
        replies: under.map((r) => say(r)),
      });
      const now = new Date();
      if (!g.lastSeenAt || now.getTime() - g.lastSeenAt.getTime() > 60_000) await db.update(guests).set({ lastSeenAt: now }).where(eq(guests.id, g.id));
      const said = page.map((m) => ({ gone: !!m.deletedAt, m: say(m, replies.filter((r) => r.parentId === m.id)) }));
      return { channel: c.name, topic: c.topic, name: g.name, expiresAt: g.expiresAt.toISOString(), messages: said.filter((x) => !x.gone || x.m.replies.length).map((x) => x.m), more: rows.length > GUEST_LIMITS.page };
    },

    /** Says something as a guest. It can't mention or link anything here, so it's only ever words. */
    async post(id: string, secret: string, body: string, parentId?: string): Promise<void> {
      const text = required(outsideText(body).replace(/@\[/g, "@ ["), "The message", GUEST_LIMITS.message);
      await db.transaction(async (tx) => {
        const { g } = await enter(tx, id, secret);
        let root: MessageRow | undefined;
        if (parentId) {
          [root] = await tx.select().from(messages).where(and(eq(messages.id, parentId), eq(messages.channelId, g.channelId), isNull(messages.parentId), since(g)));
          if (!root) throw new TeamError("not_found", "The message you're replying to isn't there any more.");
        }
        await tx.insert(messages).values({ id: newId("msg"), workspaceId: g.workspaceId, channelId: g.channelId, parentId: root?.id ?? null, authorId: g.id, guestName: g.name, body: text, createdAt: new Date() });
        if (root) {
          const others = await tx.selectDistinct({ id: messages.authorId }).from(messages).where(and(eq(messages.parentId, root.id), isNull(messages.deletedAt)));
          // Those who aren't members, or can't see the channel any more, are left out there.
          for (const who of new Set([root.authorId, ...others.map((o) => o.id)])) await core.notify(tx, { workspaceId: g.workspaceId }, who, "reply", { kind: "message", id: root.id }, `${g.name} (guest): ${text}`);
        }
        await changed(tx, g, g.channelId);
      });
    },

    /** Takes back something this guest said. */
    async unsay(id: string, secret: string, messageId: string): Promise<void> {
      await db.transaction(async (tx) => {
        const { g } = await enter(tx, id, secret);
        const [m] = await tx.update(messages).set({ body: "", deletedAt: new Date() }).where(and(eq(messages.id, messageId), eq(messages.channelId, g.channelId), eq(messages.authorId, g.id), isNull(messages.deletedAt))).returning();
        if (!m) return;
        await core.forget(tx, "message", [m.id]);
        await changed(tx, g, g.channelId);
      });
    },
  };
}
