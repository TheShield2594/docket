/**
 * Sharing something with the people in a channel or direct message. A message
 * is posted with a link to it. If it was private, everyone in the conversation
 * can read it from then on, for as long as they're in it: nothing is copied,
 * and being in the conversation is checked each time.
 */
import type { Session } from "@platform/auth";
import { and, asc, eq } from "drizzle-orm";
import type { LiveTopic } from "../model";
import { mentionToken } from "../text/index";
import type { createChat } from "./chat";
import { TeamError, type Core, type Pointer, type Tx } from "./core";
import { access, channelMembers, channels, shares } from "./db/schema";

const TOPIC: Record<string, LiveTopic> = { note: "notes", canvas: "canvas", thread: "mail", task: "tasks" };

/** Who can see a thing, as far as the person asking may know. */
export type SeenBy =
  | { everyone: true }
  | {
      everyone: false;
      owner: string;
      /** It's the asker's own, so they can share it. */
      mine: boolean;
      with: { channelId: string; label: string; people: string[]; /** Anyone in the workspace can join, and see it. */ open: boolean }[];
      /** Given to by name. */
      people: { id: string; name: string; canEdit: boolean }[];
      /** Also shared in conversations the asker isn't in. */
      more: boolean;
    };

export function createShares(core: Core, chat: ReturnType<typeof createChat>) {
  const { db } = core;

  /** Whose it is, or null if it's everyone's. */
  async function owner(tx: Tx, s: Session, p: Pointer): Promise<string | null> {
    await core.mustSee(s, p, tx);
    const id = await core.ownerOf(tx, s, p);
    if (id === undefined) throw new TeamError("invalid", "That can't be shared in a conversation.");
    return id;
  }
  const mustOwn = (s: Session, ownerId: string) => {
    if (ownerId !== s.user.id) throw new TeamError("invalid", `Only ${core.nameOf(s, ownerId)} can decide who sees this.`);
  };
  const tell = async (tx: Tx, s: Session, p: Pointer, people: string[]) => {
    const topic = TOPIC[p.kind];
    if (topic) await core.emit(tx, s, topic, p.id, [...new Set([s.user.id, ...people])]);
  };

  return {
    async share(session: Session | null, p: Pointer, channelId: string, said = ""): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const ownerId = await owner(tx, s, p);
        if (ownerId) mustOwn(s, ownerId);
        const c = await chat.mustSee(tx, s, channelId);
        if (ownerId) await tx.insert(shares).values({ workspaceId: s.workspaceId, kind: p.kind, entityId: p.id, channelId: c.id, sharedBy: s.user.id }).onConflictDoNothing();
        const { title } = await core.mustSee(s, p, tx);
        await chat.postIn(tx, s, c.id, `${said.trim() ? `${said.trim()} ` : ""}${mentionToken({ label: title, kind: p.kind, id: p.id })}`);
        if (ownerId) await tell(tx, s, p, await core.shareAudience(tx, p.kind, p.id));
      });
    },

    /** Takes it back from a conversation. The message stays, but its link stops working for the people there. */
    async unshare(session: Session | null, p: Pointer, channelId: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const ownerId = await owner(tx, s, p);
        if (!ownerId) return;
        mustOwn(s, ownerId);
        const before = await core.shareAudience(tx, p.kind, p.id);
        await tx.delete(shares).where(and(eq(shares.kind, p.kind), eq(shares.entityId, p.id), eq(shares.channelId, channelId)));
        await tell(tx, s, p, before);
        await core.tellFavourites(tx, s, p.kind, [p.id]);
      });
    },

    async seenBy(session: Session | null, p: Pointer): Promise<SeenBy> {
      const s = core.allow(session, "viewer");
      const ownerId = await owner(db, s, p);
      if (!ownerId) return { everyone: true };
      const rows = await db.select({ c: channels, userId: channelMembers.userId }).from(shares).innerJoin(channels, eq(channels.id, shares.channelId)).leftJoin(channelMembers, eq(channelMembers.channelId, channels.id)).where(and(eq(shares.kind, p.kind), eq(shares.entityId, p.id))).orderBy(asc(shares.createdAt));
      const given = await db.select().from(access).where(and(eq(access.kind, p.kind), eq(access.entityId, p.id))).orderBy(asc(access.createdAt), asc(access.userId));
      const byChannel = new Map<string, { c: (typeof rows)[number]["c"]; people: string[] }>();
      for (const r of rows) {
        const e = byChannel.get(r.c.id) ?? { c: r.c, people: [] };
        if (r.userId) e.people.push(r.userId);
        byChannel.set(r.c.id, e);
      }
      const all = [...byChannel.values()];
      const mine = ownerId === s.user.id;
      // A private conversation's name isn't told to people outside it, except whoever shared it there and has since left.
      const shown = all.filter(({ c, people }) => mine || c.type === "public" || people.includes(s.user.id));
      return {
        everyone: false,
        owner: core.nameOf(s, ownerId)!,
        mine,
        with: shown.map(({ c, people }) => ({ channelId: c.id, label: chat.label(s, c), people: people.map((id) => core.nameOf(s, id)!).sort(), open: c.type === "public" })),
        people: given.filter((g) => core.members(s).some((m) => m.user.id === g.userId)).map((g) => ({ id: g.userId, name: core.nameOf(s, g.userId)!, canEdit: g.canEdit })),
        more: shown.length < all.length,
      };
    },
  };
}
