/** What contacts and companies have alike: fields of the team's own, tags, saved views and follow-ups. */
import { AccessDenied, type Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { cleanCrmView, cleanTags, CRM_FIELD_TYPES, CRM_LIMITS, isCrmFieldType, isCrmKind, isDay, readCrmValue, type CrmData, type CrmField, type CrmKind, type CrmView } from "../crm";
import { addDays, dayOf, fromLocal, validZone } from "../time";
import { required, TeamError, type Core, type Tx } from "./core";
import { companies, contacts, crmFields, crmViews, type CrmFieldRow, type CrmViewRow } from "./db/schema";

/** The time of day follow-ups are due, on the clock of whoever chose the day. */
const FOLLOW_UP_TIME = "09:00";
/** Both have the columns used here. */
const table = (kind: CrmKind) => (kind === "contact" ? contacts : (companies as unknown as typeof contacts));

export interface CrmInput {
  tags?: string[] | undefined;
  /** As typed, by field ID. Fields that aren't in it stay as they are. */
  custom?: Record<string, string> | undefined;
}
/** What to do to several at once. Only what's given is changed. */
export interface CrmChange {
  addTag?: string | undefined;
  takeTag?: string | undefined;
  stage?: string | undefined;
  ownerId?: string | null | undefined;
  followUpOn?: string | null | undefined;
  remove?: boolean | undefined;
}
export interface CrmSeveral {
  done: number;
  failed: { id: string; name: string; error: string }[];
}

export function createCrm(core: Core) {
  const { db } = core;
  const kindOf = (kind: string): CrmKind => {
    if (!isCrmKind(kind)) throw new TeamError("invalid", "Those can't have fields or views.");
    return kind;
  };
  const oneAtATime = (tx: Tx, s: Session, what: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${what}:${s.workspaceId}`}))`);
  /** Keeps fields and their choices as they are until this is done. Before holding any contact or company, or it could wait on a change to a field that's waiting on it. */
  const holdFields = async (tx: Tx, s: Session, input: CrmInput): Promise<void> => {
    if (input.custom && Object.keys(input.custom).length) await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${`crm-fields:${s.workspaceId}`}))`);
  };
  const fieldsOf = (tx: Tx, s: Session, kind: CrmKind): Promise<CrmFieldRow[]> => tx.select().from(crmFields).where(and(eq(crmFields.workspaceId, s.workspaceId), eq(crmFields.kind, kind))).orderBy(asc(crmFields.createdAt), asc(crmFields.id));
  /** Every tag in use, the most used first. */
  async function tagsOf(tx: Tx, s: Session, kind: CrmKind): Promise<string[]> {
    const t = table(kind);
    const tag = sql<string>`unnest(${t.tags})`;
    const used = tx.select({ tag: tag.as("tag") }).from(t).where(eq(t.workspaceId, s.workspaceId)).as("used");
    return (await tx.select({ tag: used.tag }).from(used).groupBy(used.tag).orderBy(sql`count(*) desc`, asc(used.tag)).limit(500)).map((r) => r.tag);
  }

  function checkOptions(type: string, options: readonly string[]): string[] {
    if (type !== "choice") return [];
    const clean = cleanTags(options.map((o) => o.slice(0, 200)));
    if (!clean.length) throw new TeamError("invalid", "Give at least one choice.");
    if (clean.length > CRM_LIMITS.choices) throw new TeamError("invalid", `There can be ${CRM_LIMITS.choices} choices at most.`);
    return clean;
  }
  const noField = () => new TeamError("not_found", "That field doesn't exist any more.");
  const sameName = () => new TeamError("conflict", "There's already a field with that name.");

  /** The tags and values to store, checked. `has` is what's there now. */
  async function clean(tx: Tx, s: Session, kind: CrmKind, input: CrmInput, has: { tags: string[]; custom: CrmData } = { tags: [], custom: {} }): Promise<{ tags?: string[]; custom?: CrmData }> {
    const set: { tags?: string[]; custom?: CrmData } = {};
    if (input.tags !== undefined) {
      const tags = cleanTags(input.tags, input.tags.length ? [...has.tags, ...(await tagsOf(tx, s, kind))].reverse() : []);
      if (tags.length > CRM_LIMITS.tags) throw new TeamError("invalid", `There can be ${CRM_LIMITS.tags} tags at most.`);
      if (tags.some((t) => t.length > CRM_LIMITS.tag)) throw new TeamError("invalid", `A tag can have ${CRM_LIMITS.tag} characters at most.`);
      set.tags = tags;
    }
    if (input.custom !== undefined && Object.keys(input.custom).length) {
      await holdFields(tx, s, input);
      const custom = { ...has.custom };
      const fields = await fieldsOf(tx, s, kind);
      for (const [id, typed] of Object.entries(input.custom)) {
        const field = fields.find((f) => f.id === id);
        if (!field) throw noField();
        const read = readCrmValue(field, typed);
        if ("problem" in read) throw new TeamError("invalid", `${field.name}: ${read.problem}`);
        if (read.value === undefined) delete custom[id];
        else custom[id] = read.value;
      }
      set.custom = custom;
    }
    return set;
  }

  const service = {
    /** In the order they're shown. */
    async fields(session: Session | null, kind: string): Promise<CrmField[]> {
      const s = core.allow(session, "viewer");
      return fieldsOf(db, s, kindOf(kind));
    },

    async addField(session: Session | null, kind: string, input: { name: string; type: string; options?: string[] | undefined }): Promise<CrmField> {
      const s = core.allow(session, "editor");
      const k = kindOf(kind);
      const name = required(input.name, "The name", 80);
      if (!isCrmFieldType(input.type)) throw new TeamError("invalid", `Choose a type: ${Object.values(CRM_FIELD_TYPES).join(", ")}.`);
      const options = checkOptions(input.type, input.options ?? []);
      return db.transaction(async (tx) => {
        await oneAtATime(tx, s, "crm-fields");
        const all = await fieldsOf(tx, s, k);
        if (all.length >= CRM_LIMITS.fields) throw new TeamError("invalid", `There can be ${CRM_LIMITS.fields} fields at most.`);
        if (all.some((f) => f.name.toLowerCase() === name.toLowerCase())) throw sameName();
        const [row] = await tx.insert(crmFields).values({ id: newId("fld"), workspaceId: s.workspaceId, kind: k, name, type: input.type as CrmField["type"], options, createdBy: s.user.id, createdAt: new Date() }).returning();
        await core.emit(tx, s, "contacts");
        return row!;
      });
    },

    /** Renames a field, or changes what there is to choose from. A choice in use can't be taken away. */
    async updateField(session: Session | null, id: string, input: { name?: string | undefined; options?: string[] | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s, "crm-fields");
        const [f] = await tx.select().from(crmFields).where(and(eq(crmFields.id, id), eq(crmFields.workspaceId, s.workspaceId))).for("update");
        if (!f) throw noField();
        const name = input.name === undefined ? f.name : required(input.name, "The name", 80);
        if ((await fieldsOf(tx, s, f.kind)).some((o) => o.id !== id && o.name.toLowerCase() === name.toLowerCase())) throw sameName();
        let options = f.options;
        if (input.options !== undefined && f.type === "choice") {
          options = checkOptions(f.type, input.options);
          const t = table(f.kind);
          const value = sql<string>`${t.custom} ->> ${id}`;
          const used = await tx.selectDistinct({ v: value }).from(t).where(and(eq(t.workspaceId, s.workspaceId), sql`${t.custom} ? ${id}`));
          const lost = used.find((u) => !options.includes(u.v));
          if (lost) throw new TeamError("invalid", `“${lost.v}” is in use, so it can't be taken away or respelt.`);
        }
        await tx.update(crmFields).set({ name, options }).where(eq(crmFields.id, id));
        await core.emit(tx, s, "contacts");
      });
    },

    /** Deletes a field and everything in it, for everyone. */
    async removeField(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s, "crm-fields");
        const [f] = await tx.select().from(crmFields).where(and(eq(crmFields.id, id), eq(crmFields.workspaceId, s.workspaceId))).for("update");
        if (!f) throw noField();
        if (f.createdBy !== s.user.id) core.allow(s, "admin");
        const t = table(f.kind);
        await tx.update(t).set({ custom: sql`${t.custom} - ${id}::text` }).where(and(eq(t.workspaceId, s.workspaceId), sql`${t.custom} ? ${id}`));
        await tx.delete(crmFields).where(eq(crmFields.id, id));
        await core.emit(tx, s, "contacts");
      });
    },

    async tags(session: Session | null, kind: string): Promise<string[]> {
      const s = core.allow(session, "viewer");
      return tagsOf(db, s, kindOf(kind));
    },

    async views(session: Session | null, kind: string): Promise<CrmViewRow[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(crmViews).where(and(eq(crmViews.workspaceId, s.workspaceId), eq(crmViews.kind, kindOf(kind)))).orderBy(asc(crmViews.name), asc(crmViews.id));
      return rows.map((v) => ({ ...v, config: cleanCrmView(v.config) }));
    },

    /** Saves a view for everyone: a new one, or with `id` over one that's there. */
    async saveView(session: Session | null, kind: string, input: { id?: string | undefined; name?: string | undefined; config: CrmView }): Promise<CrmViewRow> {
      const s = core.allow(session, "editor");
      const k = kindOf(kind);
      const config = cleanCrmView(input.config);
      return db.transaction(async (tx) => {
        let row: CrmViewRow | undefined;
        if (input.id) [row] = await tx.update(crmViews).set({ config }).where(and(eq(crmViews.id, input.id), eq(crmViews.workspaceId, s.workspaceId), eq(crmViews.kind, k))).returning();
        else {
          const name = required(input.name ?? "", "The name", 80);
          await oneAtATime(tx, s, "crm-views");
          const [n] = await tx.select({ n: count() }).from(crmViews).where(and(eq(crmViews.workspaceId, s.workspaceId), eq(crmViews.kind, k)));
          if (n!.n >= CRM_LIMITS.views) throw new TeamError("invalid", `There are ${CRM_LIMITS.views} saved views already. Delete one first.`);
          [row] = await tx.insert(crmViews).values({ id: newId("cvw"), workspaceId: s.workspaceId, kind: k, name, config, createdBy: s.user.id }).returning();
        }
        if (!row) throw new TeamError("not_found", "That view doesn't exist any more.");
        await core.emit(tx, s, "contacts");
        return row;
      });
    },

    /** Deletes a view, not what's in it. Whoever saved it can, and admins. */
    async removeView(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const [row] = await db.select().from(crmViews).where(and(eq(crmViews.id, id), eq(crmViews.workspaceId, s.workspaceId)));
      if (!row) throw new TeamError("not_found", "That view doesn't exist any more.");
      if (row.createdBy !== s.user.id) core.allow(s, "admin");
      await db.delete(crmViews).where(eq(crmViews.id, id));
      await core.emit(db, s, "contacts");
    },

    /** Worker: tells whoever looks after someone that it's time to get in touch, or whoever chose the day if nobody does. Once for each date. */
    async remindDue(now = new Date()): Promise<number> {
      let told = 0;
      for (const kind of ["contact", "company"] as const) {
        const t = table(kind);
        told += await db.transaction(async (tx) => {
          const due = await tx
            .select({ id: t.id, workspaceId: t.workspaceId, ownerId: t.ownerId, by: t.followUpBy, on: t.followUpOn })
            .from(t)
            .where(and(lte(t.followUpAt, now), isNull(t.followUpGivenAt)))
            .orderBy(asc(t.followUpAt))
            .limit(100)
            .for("update", { skipLocked: true });
          let n = 0;
          if (due.length) await tx.update(t).set({ followUpGivenAt: now }).where(inArray(t.id, due.map((d) => d.id)));
          for (const d of due) {
            const who = d.ownerId ?? d.by;
            if (who && (await core.notify(tx, { workspaceId: d.workspaceId }, who, "followup", { kind, id: d.id }, `Planned for ${d.on}`))) n++;
            await core.emit(tx, d, "contacts", d.id);
          }
          return n;
        });
      }
      return told;
    },
  };

  return {
    service,
    clean,
    fieldsOf,
    tagsOf,
    oneAtATime,
    holdFields,

    /** Sets the day to get in touch again, or with null takes it away. The caller has checked that `s` may change `id`. */
    async followUp(tx: Tx, s: Session, about: { kind: CrmKind; id: string }, on: string | null, tz?: string, now = new Date()): Promise<void> {
      const zone = validZone(tz);
      if (on !== null) {
        const today = dayOf(now, zone);
        if (!isDay(on)) throw new TeamError("invalid", "Choose a day to follow up.");
        if (on < today || on > addDays(today, 5 * 366)) throw new TeamError("invalid", "Choose a day to follow up that's still to come, within five years.");
      }
      const t = table(about.kind);
      await tx
        .update(t)
        .set({ followUpOn: on, followUpAt: on ? fromLocal(`${on}T${FOLLOW_UP_TIME}`, zone) : null, followUpBy: on ? s.user.id : null, followUpGivenAt: null, updatedAt: now })
        .where(eq(t.id, about.id));
      await core.log(tx, s, about, "followUp", { to: on });
    },

    /** Does one thing to each of these by itself, and says which it couldn't be done to. */
    async several(ids: string[], names: (ids: string[]) => Promise<Map<string, string>>, act: (id: string) => Promise<unknown>): Promise<CrmSeveral> {
      const all = [...new Set(ids)];
      if (all.length > CRM_LIMITS.several) throw new TeamError("invalid", `Choose ${CRM_LIMITS.several} at most.`);
      const called = await names(all);
      const out: CrmSeveral = { done: 0, failed: [] };
      for (const id of all) {
        try {
          await act(id);
          out.done++;
        } catch (e) {
          if (!(e instanceof TeamError || e instanceof AccessDenied)) throw e;
          out.failed.push({ id, name: called.get(id) ?? "One that's gone", error: e.message });
        }
      }
      return out;
    },
  };
}
export type Crm = Omit<ReturnType<typeof createCrm>, "service">;
