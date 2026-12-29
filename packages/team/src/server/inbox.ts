/** One list of everything waiting for a person, whichever app it came from. */
import type { Session } from "@platform/auth";
import { and, count, desc, eq, gt, inArray, isNotNull, isNull, lte, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { EntityRef } from "../model";
import { ASKED_FOR, cleanRules, INBOX_SOURCES, offKinds, type InboxRules, type InboxSource } from "../notices";
import { TeamError, type Core, type Pointer, type Tx } from "./core";
import { inboxRules, notifications, type NotificationRow } from "./db/schema";

export interface InboxItem extends NotificationRow {
  actorName: string | null;
  about: EntityRef;
  /** Whether its person wants this type at the top. */
  pinned: boolean;
}

/** What the inbox can be narrowed to. */
export const INBOX_SHOW = INBOX_SOURCES;
export type InboxShow = InboxSource;
export interface InboxQuery {
  done?: boolean | undefined;
  unread?: boolean | undefined;
  /** True shows only things currently snoozed; false (the default) hides them until they wake. */
  snoozed?: boolean | undefined;
  show?: InboxShow | undefined;
  /** Words that all have to be in the title, the excerpt or the name of who did it. */
  q?: string | undefined;
}

/** How a notification stood before a change, so the change can be undone. */
export interface InboxState {
  id: string;
  /** Something new about the same thing gives a notification a new time. What's new isn't undone. */
  createdAt: Date;
  readAt: Date | null;
  doneAt: Date | null;
  snoozedUntilAt: Date | null;
  /** How the change left it. Whatever has changed again since then isn't put back. */
  now?: Pick<InboxState, "readAt" | "doneAt" | "snoozedUntilAt"> | undefined;
}

const MOST = 200;
/** How many are looked through for a search: titles belong to other apps, so they can't be matched in the query. */
const SEARCHED = 1000;

export function createInbox(core: Core) {
  const { db } = core;
  const mine = (s: Session) => and(eq(notifications.workspaceId, s.workspaceId), eq(notifications.userId, s.user.id));
  const awake = (now: Date) => or(isNull(notifications.snoozedUntilAt), lte(notifications.snoozedUntilAt, now));
  /** Leaves out what this person keeps out of their inbox, including what arrived before they said so. */
  const allowed = (rules: InboxRules): SQL | undefined => {
    const kinds = offKinds(rules);
    return or(inArray(notifications.type, [...ASKED_FOR]), and(rules.offTypes.length ? notInArray(notifications.type, rules.offTypes) : sql`true`, kinds.length ? notInArray(notifications.kind, kinds) : undefined));
  };
  const stateOf = ({ id, createdAt, readAt, doneAt, snoozedUntilAt }: NotificationRow): InboxState => ({ id, createdAt, readAt, doneAt, snoozedUntilAt });

  /** Changes this person's own ones among `ids`, and returns how those were. */
  async function change(session: Session | null, ids: string[], run: (tx: Tx, s: Session, rows: NotificationRow[]) => Promise<void>): Promise<InboxState[]> {
    const s = core.allow(session, "viewer");
    const list = [...new Set(ids)];
    if (!list.length) return [];
    return db.transaction(async (tx) => {
      const rows = await tx.select().from(notifications).where(and(mine(s), inArray(notifications.id, list))).orderBy(notifications.id).for("update");
      if (!rows.length) return [];
      await run(tx, s, rows);
      await core.emit(tx, s, "inbox", undefined, [s.user.id]);
      const now = new Map((await tx.select().from(notifications).where(inArray(notifications.id, rows.map((r) => r.id)))).map((r) => [r.id, r]));
      return rows.map((r) => {
        const { readAt, doneAt, snoozedUntilAt } = now.get(r.id)!;
        return { ...stateOf(r), now: { readAt, doneAt, snoozedUntilAt } };
      });
    });
  }
  /** Whether there's a newer open one of the same type about the same thing. That one stands. */
  const taken = async (tx: Tx, s: Session, r: NotificationRow) =>
    (await tx.select({ id: notifications.id }).from(notifications).where(and(mine(s), isNull(notifications.doneAt), eq(notifications.type, r.type), eq(notifications.kind, r.kind), eq(notifications.entityId, r.entityId)))).some((o) => o.id !== r.id);

  async function see(s: Session, rows: NotificationRow[], rules: InboxRules): Promise<InboxItem[]> {
    const refs = await core.resolve(s, rows.map((r) => ({ kind: r.kind, id: r.entityId })));
    // Things since deleted or made private drop out.
    return rows.flatMap((r) => {
      const about = refs.get(`${r.kind}:${r.entityId}`);
      return about ? [{ ...r, about, actorName: core.nameOf(s, r.actorId), pinned: !r.doneAt && rules.pinned.includes(r.type) }] : [];
    });
  }

  return {
    async list(session: Session | null, { done, unread, snoozed, show, q }: InboxQuery = {}): Promise<InboxItem[]> {
      const s = core.allow(session, "viewer");
      const now = new Date();
      const rules = await core.rulesOf(db, s.workspaceId, s.user.id);
      const words = (q ?? "").slice(0, 200).toLowerCase().split(/\s+/).filter(Boolean);
      const where = and(
        mine(s),
        allowed(rules),
        done ? isNotNull(notifications.doneAt) : isNull(notifications.doneAt),
        // Completed notifications stay in Done even while snoozed.
        done ? undefined : snoozed ? gt(notifications.snoozedUntilAt, now) : awake(now),
        unread ? isNull(notifications.readAt) : undefined,
        show ? inArray(notifications.kind, [...INBOX_SHOW[show]]) : undefined,
      );
      const newest = (also?: SQL) => db.select().from(notifications).where(and(where, also)).orderBy(desc(done ? notifications.doneAt : notifications.createdAt), desc(notifications.id)).limit(words.length ? SEARCHED : MOST);
      // Read apart, so that many newer things can't push a pinned one off the end.
      const rows = rules.pinned.length && !done ? (await Promise.all([newest(inArray(notifications.type, rules.pinned)), newest(notInArray(notifications.type, rules.pinned))])).flat() : await newest();
      const items = await see(s, rows, rules);
      const found = words.length
        ? items.filter((n) => {
            const text = `${n.about.title}\n${n.excerpt}\n${n.actorName ?? ""}`.toLowerCase();
            return words.every((w) => text.includes(w));
          })
        : items;
      return found.slice(0, MOST);
    },

    /** One of this person's notifications, or null if it's gone or they can't see what it's about any more. */
    async get(session: Session | null, id: string): Promise<InboxItem | null> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(notifications).where(and(mine(s), eq(notifications.id, id)));
      return (await see(s, rows, await core.rulesOf(db, s.workspaceId, s.user.id)))[0] ?? null;
    },

    async unread(session: Session | null): Promise<number> {
      const s = core.allow(session, "viewer");
      const rules = await core.rulesOf(db, s.workspaceId, s.user.id);
      const [r] = await db
        .select({ n: count() })
        .from(notifications)
        .where(and(mine(s), allowed(rules), isNull(notifications.doneAt), isNull(notifications.readAt), awake(new Date())));
      return r!.n;
    },

    // Each of these returns how things were, for `restore`.

    setDone: (session: Session | null, ids: string[], done: boolean): Promise<InboxState[]> =>
      change(session, ids, async (tx, s, rows) => {
        const now = new Date();
        for (const r of rows) {
          if (done) await tx.update(notifications).set({ doneAt: now, readAt: r.readAt ?? now, snoozedUntilAt: null }).where(eq(notifications.id, r.id));
          // A newer one about the same thing may have arrived since; that one stands.
          else if (!(await taken(tx, s, r))) await tx.update(notifications).set({ doneAt: null }).where(eq(notifications.id, r.id));
        }
      }),

    /** Marks rows read (true) or unread (false). */
    setRead: (session: Session | null, ids: string[], read: boolean): Promise<InboxState[]> =>
      change(session, ids, async (tx, _s, rows) => {
        const list = rows.filter((r) => !read || !r.readAt).map((r) => r.id);
        if (list.length) await tx.update(notifications).set({ readAt: read ? new Date() : null }).where(inArray(notifications.id, list));
      }),

    /** Keeps notifications out of the open inbox until `until`; waking is just the clock passing it. */
    async snooze(session: Session | null, ids: string[], until: Date): Promise<InboxState[]> {
      if (ids.length && (!(until instanceof Date) || Number.isNaN(until.getTime()))) throw new TeamError("invalid", "Choose a valid time to snooze until.");
      return change(session, ids, async (tx, _s, rows) => void (await tx.update(notifications).set({ snoozedUntilAt: until }).where(inArray(notifications.id, rows.map((r) => r.id)))));
    },

    unsnooze: (session: Session | null, ids: string[]): Promise<InboxState[]> =>
      change(session, ids, async (tx, _s, rows) => void (await tx.update(notifications).set({ snoozedUntilAt: null }).where(inArray(notifications.id, rows.map((r) => r.id))))),

    /** Puts notifications back exactly as they were. One that's had news since is left alone, so the news isn't lost. */
    async restore(session: Session | null, states: InboxState[]): Promise<void> {
      const isTime = (v: unknown) => v === null || (v instanceof Date && !Number.isNaN(v.getTime()));
      const areTimes = (x: Pick<InboxState, "readAt" | "doneAt" | "snoozedUntilAt">) => isTime(x.readAt) && isTime(x.doneAt) && isTime(x.snoozedUntilAt);
      if (states.some((x) => !areTimes(x) || (x.now && !areTimes(x.now)) || !x.createdAt || !isTime(x.createdAt))) throw new TeamError("invalid", "That can't be undone.");
      const was = new Map(states.map((x) => [x.id, x]));
      await change(session, [...was.keys()], async (tx, s, rows) => {
        for (const r of rows) {
          const x = was.get(r.id)!;
          const back = (k: "readAt" | "doneAt" | "snoozedUntilAt") => (x.now && x.now[k]?.getTime() !== r[k]?.getTime() ? r[k] : x[k]);
          const { createdAt } = x;
          const [readAt, doneAt, snoozedUntilAt] = [back("readAt"), back("doneAt"), back("snoozedUntilAt")];
          if (createdAt.getTime() !== r.createdAt.getTime() || (!doneAt && r.doneAt && (await taken(tx, s, r)))) continue;
          await tx.update(notifications).set({ readAt, doneAt, snoozedUntilAt }).where(eq(notifications.id, r.id));
        }
      });
    },

    rules(session: Session | null): Promise<InboxRules> {
      const s = core.allow(session, "viewer");
      return core.rulesOf(db, s.workspaceId, s.user.id);
    },

    /** Chooses what reaches this person's inbox. What's kept out from now on isn't kept anywhere; what's already there is only hidden. */
    async saveRules(session: Session | null, input: { offTypes: string[]; offSources: string[]; pinned: string[] }): Promise<void> {
      const s = core.allow(session, "viewer");
      const set = cleanRules(input);
      await db.insert(inboxRules).values({ workspaceId: s.workspaceId, userId: s.user.id, ...set }).onConflictDoUpdate({ target: [inboxRules.workspaceId, inboxRules.userId], set });
      await core.emit(db, s, "inbox", undefined, [s.user.id]);
    },

    /** Call when someone opens a thing: its notifications are read, and direct messages are done with. */
    async markSeen(session: Session | null, about: Pointer[]): Promise<boolean> {
      const s = core.allow(session, "viewer");
      const now = new Date();
      let changed = 0;
      for (const p of about) {
        const open = and(mine(s), eq(notifications.kind, p.kind), eq(notifications.entityId, p.id), isNull(notifications.doneAt));
        changed += (await db.update(notifications).set({ readAt: now, doneAt: now }).where(and(open, eq(notifications.type, "dm"))).returning({ id: notifications.id })).length;
        changed += (await db.update(notifications).set({ readAt: now }).where(and(open, isNull(notifications.readAt))).returning({ id: notifications.id })).length;
      }
      if (changed) await core.emit(db, s, "inbox", undefined, [s.user.id]);
      return changed > 0;
    },
  };
}
