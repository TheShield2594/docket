/** What each person keeps at hand in the sidebar. */
import type { Session } from "@platform/auth";
import { and, asc, count, eq } from "drizzle-orm";
import { FAVOURITE_KINDS, type EntityRef } from "../model";
import { TeamError, type Core, type Pointer } from "./core";
import { favourites } from "./db/schema";

const MOST = 50;

export function createFavourites(core: Core) {
  const { db } = core;
  const mine = (s: Session) => and(eq(favourites.workspaceId, s.workspaceId), eq(favourites.userId, s.user.id));
  const one = (s: Session, p: Pointer) => and(mine(s), eq(favourites.kind, p.kind), eq(favourites.entityId, p.id));

  return {
    /** In the order they were added. Ones in the trash, or that this person may no longer see, are left out. */
    async list(session: Session | null): Promise<EntityRef[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(favourites).where(mine(s)).orderBy(asc(favourites.createdAt), asc(favourites.entityId));
      const refs = await core.resolve(s, rows.map((r) => ({ kind: r.kind, id: r.entityId })));
      return rows.flatMap((r) => refs.get(`${r.kind}:${r.entityId}`) ?? []);
    },

    async has(session: Session | null, p: Pointer): Promise<boolean> {
      const s = core.allow(session, "viewer");
      return (await db.select({ kind: favourites.kind }).from(favourites).where(one(s, p))).length > 0;
    },

    async set(session: Session | null, p: Pointer, on: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      if (!on) return void (await db.delete(favourites).where(one(s, p)));
      if (!(FAVOURITE_KINDS as readonly string[]).includes(p.kind)) throw new TeamError("invalid", "That can't be a favourite.");
      await core.mustSee(s, p);
      const [now] = await db.select({ n: count() }).from(favourites).where(mine(s));
      if (now!.n >= MOST) throw new TeamError("invalid", `You can have ${MOST} favourites at most. Remove one first.`);
      await db.insert(favourites).values({ workspaceId: s.workspaceId, userId: s.user.id, kind: p.kind, entityId: p.id }).onConflictDoNothing();
    },
  };
}
