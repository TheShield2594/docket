import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, desc, eq, ilike, inArray, or } from "drizzle-orm";
import { CONTACT_STAGE_LABEL, CONTACT_STAGES, LIMITS, type ContactStage, type EntityRef } from "../model";
import { outsideText } from "../text/index";
import type { Comments } from "./comments";
import { like, optional, required, TeamError, type Core } from "./core";
import { contacts, type ContactRow } from "./db/schema";

export interface ContactInput {
  name: string;
  email?: string | undefined;
  phone?: string | undefined;
  company?: string | undefined;
  role?: string | undefined;
  stage?: string | undefined;
  ownerId?: string | null | undefined;
  about?: string | undefined;
}

export const EMAIL = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;

export function createContacts(core: Core, comments: Comments) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That contact doesn't exist, or it's in another workspace.");
  const mine = (s: Session, id: string) => and(eq(contacts.id, id), eq(contacts.workspaceId, s.workspaceId));
  const ref = (c: ContactRow): EntityRef => ({ kind: "contact", id: c.id, title: c.name, detail: c.company || c.email || "Contact", href: `/contacts/${c.id}` });
  const matching = (q: string) => or(ilike(contacts.name, like(q)), ilike(contacts.email, like(q)), ilike(contacts.company, like(q)));

  core.register({
    kind: "contact",
    resolve: async (tx, s, ids) => (await tx.select().from(contacts).where(and(eq(contacts.workspaceId, s.workspaceId), inArray(contacts.id, ids)))).map(ref),
    search: async (s, q, limit) => (await db.select().from(contacts).where(and(eq(contacts.workspaceId, s.workspaceId), matching(q))).orderBy(desc(contacts.updatedAt)).limit(limit)).map(ref),
    async read(tx, s, id) {
      const [c] = await tx.select().from(contacts).where(mine(s, id));
      if (!c) return null;
      const facts = { Email: c.email, Phone: c.phone, Company: c.company, Role: c.role, Stage: CONTACT_STAGE_LABEL[c.stage] };
      return { text: [c.name, ...Object.entries(facts).flatMap(([k, v]) => (v ? [`${k}: ${v}`] : [])), "", outsideText(c.about)].join("\n").trim() };
    },
  });

  function clean(s: Session, input: Partial<ContactInput>): Partial<ContactRow> {
    const set: Partial<ContactRow> = {};
    if (input.name !== undefined) set.name = required(input.name, "The name", LIMITS.title);
    if (input.email !== undefined) {
      const email = input.email.trim().toLowerCase();
      if (email && (!EMAIL.test(email) || email.length > 254)) throw new TeamError("invalid", "That email address doesn't look right.");
      set.email = email || null;
    }
    if (input.phone !== undefined) set.phone = optional(input.phone, "The phone number", 40);
    if (input.company !== undefined) set.company = optional(input.company, "The company", LIMITS.title);
    if (input.role !== undefined) set.role = optional(input.role, "The role", LIMITS.title);
    if (input.about !== undefined) set.about = optional(input.about, "The description", LIMITS.body);
    if (input.stage !== undefined) {
      if (!(CONTACT_STAGES as readonly string[]).includes(input.stage)) throw new TeamError("invalid", `"${input.stage}" isn't a stage.`);
      set.stage = input.stage as ContactStage;
    }
    if (input.ownerId !== undefined) set.ownerId = core.mustBeMember(s, input.ownerId || null);
    return set;
  }
  const taken = () => new TeamError("conflict", "Another contact already has that email address.");
  const isDuplicate = (e: unknown): boolean => {
    for (let x = e as { code?: string; cause?: unknown } | undefined; x; x = x.cause as typeof x) if (x.code === "23505") return true;
    return false;
  };

  return {
    async list(session: Session | null, query: { q?: string | undefined; stage?: string | undefined } = {}) {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.workspaceId, s.workspaceId), query.stage ? eq(contacts.stage, query.stage as ContactStage) : undefined, query.q?.trim() ? matching(query.q) : undefined))
        .orderBy(asc(contacts.name))
        .limit(500);
      return rows.map((c) => ({ ...c, ownerName: core.nameOf(s, c.ownerId) }));
    },

    async get(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const [contact] = await db.select().from(contacts).where(mine(s, id));
      if (!contact) throw notFound();
      const about = { kind: "contact", id };
      const [history, linked] = await Promise.all([comments.history(s, about), core.linked(s, about)]);
      return { contact, history, linked };
    },

    /** Contacts for these addresses, by address. */
    async byEmail(session: Session | null, emails: string[]): Promise<Map<string, ContactRow>> {
      const s = core.allow(session, "viewer");
      const wanted = [...new Set(emails.map((e) => e.toLowerCase()))];
      if (!wanted.length) return new Map();
      return new Map((await db.select().from(contacts).where(and(eq(contacts.workspaceId, s.workspaceId), inArray(contacts.email, wanted)))).map((c) => [c.email!, c]));
    },

    async create(session: Session | null, input: ContactInput): Promise<ContactRow> {
      const s = core.allow(session, "editor");
      const set = clean(s, input);
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx.insert(contacts).values({ ...set, name: set.name!, id: newId("con"), workspaceId: s.workspaceId, createdBy: s.user.id }).returning();
          await core.log(tx, s, { kind: "contact", id: row!.id }, "created");
          await core.recordText(tx, s, { kind: "contact", id: row!.id }, row!.about);
          await core.emit(tx, s, "contacts", row!.id);
          return row!;
        });
      } catch (e) {
        throw isDuplicate(e) ? taken() : e;
      }
    },

    async update(session: Session | null, id: string, input: Partial<ContactInput>): Promise<void> {
      const s = core.allow(session, "editor");
      const set = clean(s, input);
      try {
        await db.transaction(async (tx) => {
          const [row] = await tx.select().from(contacts).where(mine(s, id)).for("update");
          if (!row) throw notFound();
          await tx.update(contacts).set({ ...set, updatedAt: new Date() }).where(eq(contacts.id, id));
          const about = { kind: "contact", id };
          if (set.stage && set.stage !== row.stage) await core.log(tx, s, about, "stage", { from: CONTACT_STAGE_LABEL[row.stage], to: CONTACT_STAGE_LABEL[set.stage] });
          if (set.about !== undefined && set.about !== row.about) await core.recordText(tx, s, about, set.about);
          if (set.ownerId && set.ownerId !== row.ownerId) await core.notify(tx, s, set.ownerId, "assigned", about, set.name ?? row.name);
          await core.emit(tx, s, "contacts", id);
        });
      } catch (e) {
        throw isDuplicate(e) ? taken() : e;
      }
    },

    async comment(session: Session | null, id: string, body: string, parentId?: string) {
      const s = core.allow(session, "viewer");
      const [row] = await db.select().from(contacts).where(mine(s, id));
      if (!row) throw notFound();
      return comments.add(s, { kind: "contact", id }, body, [row.ownerId], "contacts", undefined, { parentId });
    },

    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(contacts).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        if (row.createdBy !== s.user.id) core.allow(s, "admin");
        await comments.removeAll(tx, { kind: "contact", id });
        await core.forget(tx, "contact", [id]);
        await tx.delete(contacts).where(eq(contacts.id, id));
        await core.emit(tx, s, "contacts", id);
      });
    },
  };
}
