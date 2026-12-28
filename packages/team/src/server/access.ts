/**
 * Giving private notes and canvases, and databases not everyone can change, to
 * people one by one: to read, or to change. Whoever made a thing decides. It's
 * checked each time someone opens it, so taking it back ends it at once.
 */
import type { Session } from "@platform/auth";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { LiveTopic } from "../model";
import { TeamError, type Core, type Pointer, type Tx } from "./core";
import { access, databases, notes } from "./db/schema";

const TOPIC: Record<string, LiveTopic> = { note: "notes", canvas: "canvas", database: "databases" };
export interface Given {
  id: string;
  name: string;
  canEdit: boolean;
}

export function createAccess(core: Core) {
  const { db } = core;

  /** Whose it is, and whether this person decides who can use it. */
  async function about(tx: Tx, s: Session, p: Pointer, hold = false): Promise<{ owner: string; title: string; manage: boolean; open: boolean }> {
    if (!TOPIC[p.kind]) throw new TeamError("invalid", "That can't be given to people one by one.");
    const { title } = await core.mustSee(s, p, tx);
    if (p.kind === "database") {
      const query = tx.select().from(databases).where(and(eq(databases.id, p.id), isNull(databases.deletedAt)));
      const [d] = await (hold ? query.for("update") : query);
      return { owner: d!.createdBy, title, manage: d!.createdBy === s.user.id || (d!.everyone !== "none" && core.isAdmin(s)), open: d!.everyone === "edit" };
    }
    const query = tx.select().from(notes).where(eq(notes.id, p.id));
    const [n] = await (hold ? query.for("update") : query);
    return { owner: n!.createdBy, title, manage: n!.createdBy === s.user.id, open: !n!.isPrivate };
  }

  return {
    /** Who it's been given to, for someone who can see it. */
    async list(session: Session | null, p: Pointer): Promise<{ owner: string; manage: boolean; people: Given[] }> {
      const s = core.allow(session, "viewer");
      const { owner, manage } = await about(db, s, p);
      const here = new Set(core.members(s).map((m) => m.user.id));
      const rows = await db.select().from(access).where(and(eq(access.kind, p.kind), eq(access.entityId, p.id))).orderBy(asc(access.createdAt), asc(access.userId));
      return { owner: core.nameOf(s, owner)!, manage, people: rows.filter((r) => here.has(r.userId)).map((r) => ({ id: r.userId, name: core.nameOf(s, r.userId)!, canEdit: r.canEdit })) };
    },

    /** Gives it to someone, changes what they can do with it, or takes it back. */
    async set(session: Session | null, p: Pointer, userId: string, to: "read" | "edit" | "none"): Promise<void> {
      const s = core.allow(session, "editor");
      core.mustBeMember(s, userId);
      await db.transaction(async (tx) => {
        const { owner, title, manage, open } = await about(tx, s, p, true);
        if (!manage) throw new TeamError("invalid", `Only ${core.nameOf(s, owner)} can decide who can use this.`);
        if (userId === owner) throw new TeamError("invalid", "It's theirs already.");
        const theirs = and(eq(access.kind, p.kind), eq(access.entityId, p.id), eq(access.userId, userId));
        if (to === "none") await tx.delete(access).where(theirs);
        else {
          if (open) throw new TeamError("invalid", "Everyone can change this already.");
          const [had] = await tx.select().from(access).where(theirs);
          await tx.insert(access).values({ workspaceId: s.workspaceId, kind: p.kind, entityId: p.id, userId, canEdit: to === "edit" }).onConflictDoUpdate({ target: [access.kind, access.entityId, access.userId], set: { canEdit: to === "edit" } });
          if (!had) await core.notify(tx, s, userId, "shared", p, title);
        }
        await core.emit(tx, s, TOPIC[p.kind]!, p.id, p.kind === "database" ? ((await core.databaseAudience(tx, p.id)) ?? undefined)?.concat(userId) : [owner, userId, ...(await core.shareAudience(tx, p.kind, p.id))]);
        await core.tellFavourites(tx, s, p.kind, [p.id]);
      });
    },
  };
}
