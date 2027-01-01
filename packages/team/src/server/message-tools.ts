/**
 * What people do with messages besides writing them: finding, pinning, saving, being
 * reminded of, forwarding, and sending later. Everything here asks for the same as
 * reading the message does, so what someone kept from a channel goes when they leave it.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { isEmptySearch, parseChatSearch } from "../chat-search";
import { sendAtError } from "../mail-schedule";
import { LIMITS } from "../model";
import { findMentions, mentionToken, unembed, unmention } from "../text/index";
import { dayOf, fromLocal, validZone } from "../time";
import type { Chat, MessageView } from "./chat";
import { like, required, says, TeamError, type Core, type Tx } from "./core";
import type { createFiles } from "./files";
import { channels, messagePins, messageReminders, messages, savedMessages, scheduledMessages, type ChannelRow, type MessageRow, type ScheduledMessageRow } from "./db/schema";

export const FOUND = 50;
const MOST = { pins: 100, saved: 200, scheduled: 100 } as const;

/** A message with where it was said, for lists that aren't a conversation. */
export interface FoundMessage extends MessageView {
  where: string;
  isPrivate: boolean;
  href: string;
}
export interface ScheduledView extends ScheduledMessageRow {
  where: string;
  /** What it replies to, in a few words. */
  replyTo: string | null;
}

export function createMessageTools(core: Core, chat: Chat, files: Pick<ReturnType<typeof createFiles>, "copyFrom" | "takeBack">) {
  const { db } = core;
  const { visible, findMessages, views, mustFind } = chat;

  async function found(s: Session, rows: { m: MessageRow; c: ChannelRow }[]): Promise<FoundMessage[]> {
    const seen = await views(s, rows.map((r) => r.m));
    return rows.map(({ m, c }, i) => ({ ...seen[i]!, where: c.type === "dm" ? `messages with ${chat.label(s, c)}` : chat.label(s, c), isPrivate: c.type !== "public", href: `/chat/${c.id}?at=${m.id}` }));
  }
  /** One of this person's scheduled messages, held until the change is done, so it can't be sent meanwhile. */
  const ownScheduled = (s: Session, id: string) => and(eq(scheduledMessages.id, id), eq(scheduledMessages.workspaceId, s.workspaceId), eq(scheduledMessages.authorId, s.user.id));
  const tooLate = () => new TeamError("not_found", "That message has been sent already, or was cancelled.");
  function checkTime(at: Date): Date {
    const problem = sendAtError(at);
    if (problem) throw new TeamError("invalid", problem);
    return at;
  }

  return {
    /** Messages this person can see that fit a search such as `from:ada has:link lease`, the newest first. `tz` is where they are. */
    async find(session: Session | null, q: string, tz: string): Promise<{ messages: FoundMessage[]; more: boolean }> {
      const s = core.allow(session, "viewer");
      const zone = validZone(tz);
      const want = parseChatSearch(q, dayOf(new Date(), zone));
      if (isEmptySearch(want)) return { messages: [], more: false };
      const where: (SQL | undefined)[] = [visible(s), eq(messages.workspaceId, s.workspaceId), isNull(messages.deletedAt)];
      for (const who of want.from) {
        const name = who.toLowerCase();
        const ids = name === "me" ? [s.user.id] : core.members(s).filter((m) => m.user.name.toLowerCase().includes(name)).map((m) => m.user.id);
        where.push(or(ids.length ? inArray(messages.authorId, ids) : undefined, name === "me" ? undefined : ilike(messages.guestName, like(who))) ?? sql`false`);
      }
      if (want.in.length) {
        const all = await db.select().from(channels).where(visible(s));
        for (const place of want.in) {
          const name = place.toLowerCase();
          const near = all.filter((c) => chat.label(s, c).toLowerCase().includes(name));
          const exact = near.filter((c) => c.name.toLowerCase() === name);
          const ids = (exact.length ? exact : near).map((c) => c.id);
          where.push(ids.length ? inArray(messages.channelId, ids) : sql`false`);
        }
      }
      if (want.after) where.push(gte(messages.createdAt, fromLocal(`${want.after}T00:00`, zone)));
      if (want.before) where.push(lt(messages.createdAt, fromLocal(`${want.before}T00:00`, zone)));
      if (want.hasFile) where.push(sql`${messages.body} like '%](file:%'`);
      if (want.hasLink) where.push(sql`${messages.body} ~* 'https?://'`);
      if (want.isThread) where.push(or(isNotNull(messages.parentId), sql`exists (select 1 from ${messages} as reply where reply.parent_id = ${messages.id} and reply.deleted_at is null)`));
      for (const word of want.words) where.push(says(messages.body, word));
      const rows = await findMessages(db).where(and(...where)).orderBy(desc(messages.createdAt), desc(messages.id)).limit(FOUND + 1);
      return { messages: await found(s, rows.slice(0, FOUND)), more: rows.length > FOUND };
    },

    /** Keeps a message at hand for everyone in the channel, or stops. Anyone who can write there can do either. */
    async pin(session: Session | null, messageId: string, on: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const { m, c } = await mustFind(tx, s, messageId);
        if (on) {
          const [n] = await tx.select({ n: count() }).from(messagePins).where(eq(messagePins.channelId, c.id));
          if (n!.n >= MOST.pins) throw new TeamError("invalid", `A channel can have ${MOST.pins} pinned messages. Unpin one first.`);
          await tx.insert(messagePins).values({ messageId: m.id, channelId: c.id, pinnedBy: s.user.id }).onConflictDoNothing();
        } else await tx.delete(messagePins).where(eq(messagePins.messageId, m.id));
        await core.emit(tx, s, "chat", c.id, await chat.audience(tx, c));
      });
    },
    async pins(session: Session | null, channelId: string): Promise<FoundMessage[]> {
      const s = core.allow(session, "viewer");
      await chat.mustSee(db, s, channelId);
      const rows = await db.select({ m: messages, c: channels }).from(messagePins).innerJoin(messages, eq(messages.id, messagePins.messageId)).innerJoin(channels, eq(channels.id, messages.channelId)).where(and(eq(messagePins.channelId, channelId), visible(s), isNull(messages.deletedAt))).orderBy(desc(messagePins.createdAt)).limit(MOST.pins);
      return found(s, rows);
    },

    /** Keeps a message for this person only, or stops. */
    async save(session: Session | null, messageId: string, on: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const { m, c } = await mustFind(tx, s, messageId);
        if (on) await tx.insert(savedMessages).values({ messageId: m.id, userId: s.user.id, workspaceId: s.workspaceId }).onConflictDoNothing();
        else await tx.delete(savedMessages).where(and(eq(savedMessages.messageId, m.id), eq(savedMessages.userId, s.user.id)));
        await core.emit(tx, s, "chat", c.id, [s.user.id]);
      });
    },
    /** What this person saved, and what they're to be reminded of. */
    async saved(session: Session | null): Promise<{ saved: FoundMessage[]; reminders: FoundMessage[] }> {
      const s = core.allow(session, "viewer");
      const list = async (t: typeof savedMessages | typeof messageReminders, order: SQL) =>
        found(s, await db.select({ m: messages, c: channels }).from(t).innerJoin(messages, eq(messages.id, t.messageId)).innerJoin(channels, eq(channels.id, messages.channelId)).where(and(eq(t.userId, s.user.id), eq(t.workspaceId, s.workspaceId), visible(s), isNull(messages.deletedAt))).orderBy(order).limit(MOST.saved));
      const [saved, reminders] = await Promise.all([list(savedMessages, desc(savedMessages.createdAt)), list(messageReminders, asc(messageReminders.remindAt))]);
      return { saved, reminders };
    },

    /** Puts a message in this person's inbox at a time of their choosing. Null takes that back. */
    async remind(session: Session | null, messageId: string, at: Date | null): Promise<void> {
      const s = core.allow(session, "viewer");
      if (at) {
        const problem = sendAtError(at);
        if (problem) throw new TeamError("invalid", problem === "Choose a date and time to send it." ? "Choose a date and time to be reminded." : problem);
      }
      await db.transaction(async (tx) => {
        const { m, c } = await mustFind(tx, s, messageId);
        if (at) await tx.insert(messageReminders).values({ messageId: m.id, userId: s.user.id, workspaceId: s.workspaceId, remindAt: at }).onConflictDoUpdate({ target: [messageReminders.userId, messageReminders.messageId], set: { remindAt: at } });
        else await tx.delete(messageReminders).where(and(eq(messageReminders.messageId, m.id), eq(messageReminders.userId, s.user.id)));
        await core.emit(tx, s, "chat", c.id, [s.user.id]);
      });
    },
    /** Worker: gives the reminders that are due. The row goes with the notification, so each comes once. Returns how many. */
    async remindDue(now = new Date()): Promise<number> {
      return db.transaction(async (tx) => {
        const due = await tx.select({ r: messageReminders, body: messages.body, channelId: messages.channelId }).from(messageReminders).innerJoin(messages, eq(messages.id, messageReminders.messageId)).where(lte(messageReminders.remindAt, now)).orderBy(asc(messageReminders.remindAt)).limit(100).for("update", { of: messageReminders, skipLocked: true });
        for (const { r, body, channelId } of due) {
          await tx.delete(messageReminders).where(and(eq(messageReminders.messageId, r.messageId), eq(messageReminders.userId, r.userId)));
          await core.notify(tx, { workspaceId: r.workspaceId }, r.userId, "remindme", { kind: "message", id: r.messageId }, body);
          await core.emit(tx, r, "chat", channelId, [r.userId]);
        }
        return due.length;
      });
    },

    /** A message about to be forwarded, or null if it's gone. */
    async forwardable(session: Session | null, messageId: string): Promise<FoundMessage | null> {
      const s = core.allow(session, "viewer");
      const rows = await findMessages(db).where(and(eq(messages.id, messageId), visible(s), isNull(messages.deletedAt)));
      return (await found(s, rows))[0] ?? null;
    },
    /**
     * Repeats a message somewhere else, with a link back for those who can open it. `confirmed` is needed for what was said in
     * private. Files of that private conversation are copied, as the people there couldn't open them, if this person may add files.
     */
    async forward(session: Session | null, messageId: string, input: { channelId: string; note?: string; confirmed?: boolean }): Promise<MessageRow> {
      const s = core.allow(session, "viewer");
      const away = (c: ChannelRow) => c.type !== "public" && c.id !== input.channelId;
      const write = async (tx: Tx, copies: ReadonlyMap<string, string>) => {
        const { m, c } = await mustFind(tx, s, messageId);
        const isPrivate = c.type !== "public";
        if (away(c) && !input.confirmed) throw new TeamError("invalid", "This was said in private. Confirm that you want to show it to the people there.");
        const by = m.guestName ? `${m.guestName} (guest)` : core.nameOf(s, m.authorId)!;
        // A private conversation isn't named to people outside it.
        const head = `${input.note?.trim() ? `${input.note.trim()}\n\n` : ""}Forwarded from ${by}${isPrivate ? "" : ` in ${chat.label(s, c)}`}: ${mentionToken({ label: "original message", kind: "message", id: m.id })}\n\n`;
        const said = unmention(unembed(m.body)).replace(/\]\(file:([A-Za-z0-9_]+)\)/g, (all, id: string) => (copies.has(id) ? `](file:${copies.get(id)})` : all));
        const quote = said.split(/\r?\n/).map((l) => `> ${l}`).join("\n");
        if (head.length + quote.length > LIMITS.body) throw new TeamError("invalid", "Together that's too long to send. Share a link to the message instead.");
        return { m, c, text: head + quote };
      };
      // Everything that could be wrong is found before anything is copied.
      const { m, c } = await db.transaction(async (tx) => {
        await chat.mustBeOpen(tx, (await chat.mustSee(tx, s, input.channelId)).id);
        return write(tx, new Map());
      });
      const attached = away(c) && core.canStill(s.workspaceId, s.user.id, "editor") ? findMentions(m.body).filter((x) => x.kind === "file").map((x) => x.id) : [];
      const copies = attached.length ? await files.copyFrom(s, attached, c.id, input.channelId) : new Map<string, string>();
      try {
        return await db.transaction(async (tx) => {
          const now = await write(tx, copies);
          // It may have other files in it by now, or say something else than what was agreed to.
          if (attached.length && now.m.body !== m.body) throw new TeamError("conflict", "This message was changed just now. Look at it again before you forward it.");
          return chat.postIn(tx, s, input.channelId, now.text);
        });
      } catch (e) {
        if (copies.size) await files.takeBack(s, [...copies.values()]);
        throw e;
      }
    },

    /** Writes a message now for the worker to send at `sendAt`. */
    async schedule(session: Session | null, channelId: string, body: string, sendAt: Date, parentId?: string): Promise<ScheduledMessageRow> {
      const s = core.allow(session, "viewer");
      const text = required(body, "The message", LIMITS.body);
      checkTime(sendAt);
      return db.transaction(async (tx) => {
        const c = await chat.mustSee(tx, s, channelId);
        await chat.mustBeOpen(tx, c.id);
        if (parentId) {
          const [root] = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.id, parentId), eq(messages.channelId, c.id)));
          if (!root) throw new TeamError("not_found", "The message you're replying to doesn't exist.");
        }
        const [n] = await tx.select({ n: count() }).from(scheduledMessages).where(and(eq(scheduledMessages.workspaceId, s.workspaceId), eq(scheduledMessages.authorId, s.user.id)));
        if (n!.n >= MOST.scheduled) throw new TeamError("invalid", `You can have ${MOST.scheduled} messages waiting to be sent.`);
        const [row] = await tx.insert(scheduledMessages).values({ id: newId("sch"), workspaceId: s.workspaceId, channelId: c.id, parentId: parentId ?? null, authorId: s.user.id, body: text, sendAt }).returning();
        await core.emit(tx, s, "chat", c.id, [s.user.id]);
        return row!;
      });
    },
    /** This person's messages waiting to be sent, the next first. */
    async scheduled(session: Session | null): Promise<ScheduledView[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select({ x: scheduledMessages, c: channels, root: messages.body }).from(scheduledMessages).innerJoin(channels, eq(channels.id, scheduledMessages.channelId)).leftJoin(messages, eq(messages.id, scheduledMessages.parentId)).where(and(eq(scheduledMessages.workspaceId, s.workspaceId), eq(scheduledMessages.authorId, s.user.id))).orderBy(asc(scheduledMessages.sendAt));
      if (!rows.length) return [];
      const open = new Set((await db.select({ id: channels.id }).from(channels).where(and(visible(s), inArray(channels.id, rows.map((r) => r.c.id))))).map((c) => c.id));
      // Someone taken out of a channel still finds what they wrote, but nothing about the place.
      return rows.map(({ x, c, root }) => ({ ...x, where: open.has(c.id) ? chat.label(s, c) : "a conversation you're no longer in", replyTo: open.has(c.id) ? root : null }));
    },
    async reschedule(session: Session | null, id: string, input: { body: string; sendAt: Date }): Promise<void> {
      const s = core.allow(session, "viewer");
      const text = required(input.body, "The message", LIMITS.body);
      const rows = await db.update(scheduledMessages).set({ body: text, sendAt: checkTime(input.sendAt), problem: null }).where(ownScheduled(s, id)).returning();
      if (!rows.length) throw tooLate();
      await core.emit(db, s, "chat", rows[0]!.channelId, [s.user.id]);
    },
    async cancelScheduled(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "viewer");
      const rows = await db.delete(scheduledMessages).where(ownScheduled(s, id)).returning();
      if (!rows.length) throw tooLate();
      await core.emit(db, s, "chat", rows[0]!.channelId, [s.user.id]);
    },
    /** Sends one without waiting for its time. */
    async sendScheduledNow(session: Session | null, id: string): Promise<MessageRow> {
      const s = core.allow(session, "viewer");
      return db.transaction(async (tx) => {
        const [x] = await tx.delete(scheduledMessages).where(ownScheduled(s, id)).returning();
        if (!x) throw tooLate();
        return chat.postIn(tx, s, x.channelId, x.body, x.parentId ?? undefined);
      });
    },
    /** Worker: sends what's due, as whoever wrote it and with what they may do by then. Returns how many were sent. */
    async sendDue(now = new Date()): Promise<number> {
      let sent = 0;
      for (let i = 0; i < 200; i++) {
        const more = await db.transaction(async (tx) => {
          // Held while it's sent, so a second worker or a last-minute cancellation waits or passes it by.
          const [x] = await tx.select().from(scheduledMessages).where(and(lte(scheduledMessages.sendAt, now), isNull(scheduledMessages.problem))).orderBy(asc(scheduledMessages.sendAt)).limit(1).for("update", { skipLocked: true });
          if (!x) return false;
          const user = core.members({ workspaceId: x.workspaceId } as Session).find((m) => m.user.id === x.authorId)?.user;
          try {
            if (!user) throw new TeamError("not_found", "You weren't in the workspace any more.");
            await tx.transaction(async (inner) => {
              await inner.delete(scheduledMessages).where(eq(scheduledMessages.id, x.id));
              await chat.postIn(inner, { user, workspaceId: x.workspaceId }, x.channelId, x.body, x.parentId ?? undefined);
            });
            sent++;
          } catch (e) {
            if (!(e instanceof TeamError)) console.error("Scheduled message:", e);
            // Kept for its author, and out of the way of the rest.
            await tx.update(scheduledMessages).set({ problem: e instanceof TeamError ? e.message : "Something went wrong while sending it." }).where(eq(scheduledMessages.id, x.id));
            await core.emit(tx, x, "chat", x.channelId, [x.authorId]);
          }
          return true;
        });
        if (!more) break;
      }
      return sent;
    },
  };
}
