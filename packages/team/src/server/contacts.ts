import type { Session } from "@platform/auth";
import { csvText, newId, parseCsv } from "@platform/core";
import { and, arrayOverlaps, asc, desc, eq, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { contactsFromTable, contactsFromVCards, contactsToCsv, contactsToVCards, type FileContact } from "../contact-files";
import { createMatcher, findPairs, scoreMatch, type Match, nameWords } from "../contact-match";
import { cleanTags, CRM_LIMITS, crmValueText, fitsCrmView, readCrmValue, sortCrm, linkKey, webAddress, type CrmField, type CrmView } from "../crm";
import { CONTACT_STAGE_LABEL, CONTACT_STAGES, LIMITS, type ContactStage, type EntityRef } from "../model";
import { outsideText } from "../text/index";
import { dayOf, validZone } from "../time";
import type { Comments } from "./comments";
import { like, optional, required, TeamError, type Core, type Tx } from "./core";
import type { Crm, CrmChange, CrmInput, CrmSeveral } from "./crm";
import { activity, assistantDrafts, comments as commentsTable, contacts, databases, links, mergedContacts, mutes, notifications, tableRows, tableViews, type ContactRow } from "./db/schema";

export interface ContactInput extends CrmInput {
  name: string;
  /** The main address. The others stay as they are. */
  email?: string | undefined;
  /** All of them, the main one first. Instead of `email`. */
  emails?: string[] | undefined;
  phone?: string | undefined;
  /** All of them, the main one first. Instead of `phone`. */
  phones?: string[] | undefined;
  website?: string | undefined;
  /** Web addresses of their pages elsewhere. */
  social?: string[] | undefined;
  company?: string | undefined;
  role?: string | undefined;
  stage?: string | undefined;
  ownerId?: string | null | undefined;
  about?: string | undefined;
}

export const EMAIL = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;

/** Every address a contact has, the main one first. */
export const emailsOf = (c: Pick<ContactRow, "email" | "otherEmails">): string[] => [...(c.email ? [c.email] : []), ...c.otherEmails];
export const phonesOf = (c: Pick<ContactRow, "phone" | "otherPhones">): string[] => [...(c.phone ? [c.phone] : []), ...c.otherPhones];

/** Somebody in a file who's probably here already. */
export interface ImportMatch {
  row: number;
  name: string;
  /** Who they look like, and how: a contact, or someone earlier in the same file. */
  like: { id: string | null; name: string; row?: number | undefined };
  why: string[];
  /** Nobody can be added with an address another contact has. */
  canAdd: boolean;
}
export interface ImportReport {
  /** How many were added, or would be. */
  added: number;
  /** How many contacts got something they didn't have. */
  filled: number;
  /** Rows nothing was made of, with why. */
  skipped: { row: number; name: string; why: string }[];
  /** Likely duplicates nothing was done with. */
  duplicates: ImportMatch[];
  /** Columns that aren't for anything known here. */
  ignored: string[];
}
/** What to do with a likely duplicate, by its row: add it anyway, or give this contact, which it was shown to be like, what that doesn't have yet. */
export type ImportChoices = Record<number, "add" | { fill: string }>;

type Checked = Pick<ContactRow, "name" | "email" | "otherEmails" | "phone" | "otherPhones" | "website" | "social" | "company" | "role" | "stage" | "about" | "tags" | "custom">;
const matchable = <T extends Pick<ContactRow, "name" | "email" | "otherEmails" | "phone" | "otherPhones" | "company">>(c: T) => ({ name: c.name, emails: emailsOf(c), phones: phonesOf(c), company: c.company, of: c });
const distinct = (list: readonly string[], key = (x: string) => x.toLowerCase()): string[] => {
  const out = new Map<string, string>();
  for (const x of list) if (!out.has(key(x))) out.set(key(x), x);
  return [...out.values()];
};
const sameNumber = (p: string): string => p.replace(/[^\d+]/g, "") || p;

/** What a contact is found by besides their name, main address and company. */
const searchText = (c: Pick<ContactRow, "otherEmails" | "phone" | "otherPhones" | "tags">): string => [...c.otherEmails, ...phonesOf(c), ...c.tags].join("\n");

/** One contact with what another has that it doesn't. Where both say something different, `a` keeps its own and the rest is noted in what's said about them. */
export function combine(a: Checked, b: Checked, fields: readonly CrmField[] = []): Checked {
  const emails = distinct([...emailsOf(a), ...emailsOf(b)]);
  const phones = distinct([...phonesOf(a), ...phonesOf(b)], sameNumber);
  const plain = (x: string) => x.replace(/\s+/g, " ").toLowerCase();
  const differs = [
    ...(["name", "company", "role", "website"] as const).flatMap((k) => (b[k] && a[k] && plain(b[k]) !== plain(a[k]) ? [`${{ name: "Name", company: "Company", role: "Role", website: "Website" }[k]}: ${b[k]}`] : [])),
    ...fields.flatMap((f) => (a.custom[f.id] !== undefined && b.custom[f.id] !== undefined && a.custom[f.id] !== b.custom[f.id] ? [`${f.name}: ${crmValueText(b.custom[f.id])}`] : [])),
  ];
  // Said once, however often the same is added.
  const aside = [...(differs.length ? [`Also had: ${differs.join(", ")}`] : []), b.about].filter((x) => x && !a.about.includes(x));
  return {
    name: a.name,
    email: emails[0] ?? null,
    otherEmails: emails.slice(1),
    phone: phones[0] ?? "",
    otherPhones: phones.slice(1),
    website: a.website || b.website,
    social: distinct([...a.social, ...b.social], linkKey),
    company: a.company || b.company,
    role: a.role || b.role,
    stage: a.stage,
    about: [a.about, ...aside].filter(Boolean).join("\n\n"),
    tags: cleanTags([...a.tags, ...b.tags]),
    custom: { ...b.custom, ...a.custom },
  };
}

export function createContacts(core: Core, comments: Comments, crm: Crm) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That contact doesn't exist, or it's in another workspace.");
  const ours = (s: Session) => eq(contacts.workspaceId, s.workspaceId);
  const mine = (s: Session, id: string) => and(eq(contacts.id, id), ours(s));
  const ref = (c: ContactRow): EntityRef => ({ kind: "contact", id: c.id, title: c.name, detail: c.company || c.email || "Contact", href: `/contacts/${c.id}` });
  const matching = (q: string) => or(ilike(contacts.name, like(q)), ilike(contacts.email, like(q)), ilike(contacts.company, like(q)), ilike(contacts.search, like(q)));
  /** Addresses can't be checked and stored by two people at once. */
  const holdAddresses = (tx: Tx, s: Session) => crm.oneAtATime(tx, s, "contact-addresses");
  /** Which contacts these IDs stand for now, by the ones that were merged into another. */
  const mergedInto = async (tx: Tx, ids: string[]) => new Map(ids.length ? (await tx.select({ id: mergedContacts.id, into: mergedContacts.intoId }).from(mergedContacts).where(inArray(mergedContacts.id, ids))).map((m) => [m.id, m.into]) : []);

  core.register({
    kind: "contact",
    async resolve(tx, s, ids) {
      const found = (await tx.select().from(contacts).where(and(ours(s), inArray(contacts.id, ids)))).map(ref);
      const lost = ids.filter((id) => !found.some((f) => f.id === id));
      const into = await mergedInto(tx, lost);
      if (!into.size) return found;
      const now = new Map((await tx.select().from(contacts).where(and(ours(s), inArray(contacts.id, [...into.values()])))).map((c) => [c.id, ref(c)]));
      // Known by the ID that was asked for.
      return [...found, ...[...into].flatMap(([id, to]) => (now.has(to) ? [{ ...now.get(to)!, id }] : []))];
    },
    now: mergedInto,
    search: async (s, q, limit) => (await db.select().from(contacts).where(and(ours(s), matching(q))).orderBy(desc(contacts.updatedAt)).limit(limit)).map(ref),
    async read(tx, s, id) {
      const c = await find(tx, s, id);
      if (!c) return null;
      const own = (await crm.fieldsOf(tx, s, "contact")).map((f) => [f.name, c.custom[f.id]] as const);
      const facts = { Email: emailsOf(c).join(", "), Phone: phonesOf(c).join(", "), Company: c.company, Role: c.role, Stage: CONTACT_STAGE_LABEL[c.stage], Website: c.website, Tags: c.tags.join(", "), "Follow up on": c.followUpOn };
      return { text: [c.name, ...[...Object.entries(facts), ...own].flatMap(([k, v]) => (v || v === 0 ? [`${k}: ${v === true ? "Yes" : v}`] : [])), "", outsideText(c.about)].join("\n").trim() };
    },
  });

  /** The contact with this ID, or the one it was merged into. */
  async function find(tx: Tx, s: Session, id: string): Promise<ContactRow | undefined> {
    const [row] = await tx.select().from(contacts).where(mine(s, id));
    if (row) return row;
    const into = (await mergedInto(tx, [id])).get(id);
    return into ? (await tx.select().from(contacts).where(mine(s, into)))[0] : undefined;
  }

  function cleanEmails(list: readonly string[]): string[] {
    const all = distinct(list.map((e) => e.trim().toLowerCase()).filter(Boolean));
    const bad = all.find((e) => !EMAIL.test(e) || e.length > 254);
    if (bad) throw new TeamError("invalid", all.length > 1 ? `“${bad.slice(0, 80)}” doesn't look like an email address.` : "That email address doesn't look right.");
    if (all.length > CRM_LIMITS.methods) throw new TeamError("invalid", `Someone can have ${CRM_LIMITS.methods} email addresses at most.`);
    return all;
  }
  function cleanPhones(list: readonly string[]): string[] {
    const all = distinct(list.map((p) => optional(p, "The phone number", 40)).filter(Boolean), sameNumber);
    if (all.length > CRM_LIMITS.methods) throw new TeamError("invalid", `Someone can have ${CRM_LIMITS.methods} phone numbers at most.`);
    return all;
  }
  function cleanUrl(text: string): string {
    const url = webAddress(text);
    if (!url) throw new TeamError("invalid", `“${text.trim().slice(0, 80)}” isn't a web address.`);
    return url;
  }

  /** Everything but tags and the team's own fields, which need the database. */
  function clean(s: Session, input: Partial<ContactInput>, has?: ContactRow): Partial<ContactRow> {
    const set: Partial<ContactRow> = {};
    if (input.name !== undefined) set.name = required(input.name, "The name", LIMITS.title);
    if (input.emails !== undefined || input.email !== undefined) {
      const [first, ...others] = cleanEmails(input.emails ?? [input.email!, ...(has?.otherEmails ?? [])]);
      // Emptying the main one leaves the others where they are.
      if (input.emails === undefined && !input.email!.trim()) set.email = null;
      else Object.assign(set, { email: first ?? null, otherEmails: others });
    }
    if (input.phones !== undefined || input.phone !== undefined) {
      const [first, ...others] = cleanPhones(input.phones ?? [input.phone!, ...(has?.otherPhones ?? [])]);
      if (input.phones === undefined && !input.phone!.trim()) set.phone = "";
      else Object.assign(set, { phone: first ?? "", otherPhones: others });
    }
    if (input.website !== undefined) set.website = input.website.trim() ? cleanUrl(input.website) : "";
    if (input.social !== undefined) {
      set.social = distinct(input.social.filter((l) => l.trim()).map(cleanUrl), linkKey);
      if (set.social.length > CRM_LIMITS.links) throw new TeamError("invalid", `Someone can have ${CRM_LIMITS.links} links at most.`);
    }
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
  const withEmail = (emails: string[]) => or(inArray(contacts.email, emails), arrayOverlaps(contacts.otherEmails, emails));
  /** No two contacts have the same address, whether it's their main one or not. Call with the addresses held. */
  async function mustBeFree(tx: Tx, s: Session, emails: string[], except: string[]): Promise<void> {
    if (!emails.length) return;
    const has = await tx.select({ id: contacts.id }).from(contacts).where(and(ours(s), withEmail(emails)));
    if (has.some((c) => !except.includes(c.id))) throw taken();
  }
  const EMPTY = { email: null, otherEmails: [], phone: "", otherPhones: [], tags: [] as string[] };

  async function change(tx: Tx, s: Session, id: string, input: Partial<ContactInput>): Promise<void> {
    if (input.email !== undefined || input.emails !== undefined) await holdAddresses(tx, s);
    await crm.holdFields(tx, s, input);
    const [row] = await tx.select().from(contacts).where(mine(s, id)).for("update");
    if (!row) throw notFound();
    const set = { ...clean(s, input, row), ...(await crm.clean(tx, s, "contact", input, row)) };
    if (set.email !== undefined || set.otherEmails) await mustBeFree(tx, s, emailsOf({ ...row, ...set }), [id]);
    await tx.update(contacts).set({ ...set, search: searchText({ ...row, ...set }), updatedAt: new Date() }).where(eq(contacts.id, id));
    const about = { kind: "contact", id };
    if (set.stage && set.stage !== row.stage) await core.log(tx, s, about, "stage", { from: CONTACT_STAGE_LABEL[row.stage], to: CONTACT_STAGE_LABEL[set.stage] });
    if (set.about !== undefined && set.about !== row.about) await core.recordText(tx, s, about, set.about);
    if (set.ownerId && set.ownerId !== row.ownerId) await core.notify(tx, s, set.ownerId, "assigned", about, set.name ?? row.name);
    await core.emit(tx, s, "contacts", id);
  }

  async function removeOne(tx: Tx, s: Session, id: string): Promise<void> {
    const [row] = await tx.select().from(contacts).where(mine(s, id)).for("update");
    if (!row) throw notFound();
    if (row.createdBy !== s.user.id) core.allow(s, "admin");
    await comments.removeAll(tx, { kind: "contact", id });
    await core.forget(tx, "contact", [id]);
    await tx.delete(contacts).where(eq(contacts.id, id));
    await core.emit(tx, s, "contacts", id);
  }

  /** Puts everything that pointed at one contact on another. Whatever is on both already stays once. */
  async function repoint(tx: Tx, s: Session, from: string, to: string): Promise<void> {
    for (const side of ["from", "to"] as const) {
      const [kind, id] = side === "from" ? [links.fromKind, links.fromId] : [links.toKind, links.toId];
      const old = and(eq(links.workspaceId, s.workspaceId), eq(kind, "contact"), eq(id, from));
      // A link between the two of them would be one to itself.
      const rows = (await tx.select().from(links).where(old)).filter((l) => !(side === "from" ? l.toKind === "contact" && l.toId === to : l.fromKind === "contact" && l.fromId === to));
      for (let i = 0; i < rows.length; i += 1000) await tx.insert(links).values(rows.slice(i, i + 1000).map((l) => (side === "from" ? { ...l, fromId: to } : { ...l, toId: to }))).onConflictDoNothing();
      await tx.delete(links).where(old);
    }
    await tx.update(commentsTable).set({ entityId: to }).where(and(eq(commentsTable.kind, "contact"), eq(commentsTable.entityId, from)));
    await tx.update(activity).set({ entityId: to }).where(and(eq(activity.kind, "contact"), eq(activity.entityId, from)));
    await tx.update(assistantDrafts).set({ madeId: to }).where(and(eq(assistantDrafts.madeKind, "contact"), eq(assistantDrafts.madeId, from)));

    // One open notification for each reason: where someone has it for both, the newer stays.
    const told = await tx.select().from(notifications).where(and(eq(notifications.kind, "contact"), inArray(notifications.entityId, [from, to]))).orderBy(desc(notifications.createdAt), desc(notifications.id)).for("update");
    const open = new Set<string>();
    const extra: string[] = [];
    for (const n of told) {
      const key = `${n.userId}:${n.type}`;
      if (n.doneAt) continue;
      if (open.has(key)) extra.push(n.id);
      open.add(key);
    }
    if (extra.length) await tx.delete(notifications).where(inArray(notifications.id, extra));
    await tx.update(notifications).set({ entityId: to }).where(and(eq(notifications.kind, "contact"), eq(notifications.entityId, from)));
    if (told.length) await core.emit(tx, s, "inbox", undefined, [...new Set(told.map((n) => n.userId))]);
    const muted = await tx.delete(mutes).where(and(eq(mutes.kind, "contact"), eq(mutes.entityId, from))).returning();
    if (muted.length) await tx.insert(mutes).values(muted.map((m) => ({ ...m, entityId: to }))).onConflictDoNothing();

    // Cells, templates and filters keep a link as `contact:id`, in quotes as it's JSON. IDs are random letters and digits, so nothing else can look like one.
    const [was, now] = [`"contact:${from}"`, `"contact:${to}"`];
    const theirs = tx.select({ id: databases.id }).from(databases).where(eq(databases.workspaceId, s.workspaceId));
    const holds = (column: typeof tableRows.data | typeof databases.templates | typeof tableViews.config) => sql`position(${was} in ${column}::text) > 0`;
    const swapped = (column: typeof tableRows.data | typeof databases.templates | typeof tableViews.config) => sql`replace(${column}::text, ${was}, ${now})::jsonb`;
    await tx.update(tableRows).set({ data: swapped(tableRows.data) }).where(and(inArray(tableRows.databaseId, theirs), holds(tableRows.data)));
    await tx.update(databases).set({ templates: swapped(databases.templates) }).where(and(eq(databases.workspaceId, s.workspaceId), holds(databases.templates)));
    await tx.update(tableViews).set({ config: swapped(tableViews.config) }).where(and(inArray(tableViews.databaseId, theirs), holds(tableViews.config)));

    await tx.update(mergedContacts).set({ intoId: to }).where(eq(mergedContacts.intoId, from));
  }

  /** Someone from a file as they'd be stored, or why they can't be. */
  function fromFile(p: FileContact, fields: CrmField[], known: string[]): { is: Checked } | { why: string } {
    if (!p.name) return { why: "There's no name, company or email address." };
    if (p.name.length > LIMITS.title) return { why: "The name is too long." };
    try {
      const [email, ...otherEmails] = cleanEmails(p.emails);
      const [phone, ...otherPhones] = cleanPhones(p.phones);
      const custom: Checked["custom"] = {};
      for (const [id, typed] of Object.entries(p.custom)) {
        const field = fields.find((f) => f.id === id)!;
        const read = readCrmValue(field, typed);
        if ("problem" in read) return { why: `${field.name}: ${read.problem}` };
        if (read.value !== undefined) custom[id] = read.value;
      }
      const tags = cleanTags(p.tags, known);
      if (tags.length > CRM_LIMITS.tags || tags.some((t) => t.length > CRM_LIMITS.tag)) return { why: `There are too many tags, or one is longer than ${CRM_LIMITS.tag} characters.` };
      // A web address that isn't one is kept as text, as is anything else there's no room for.
      const website = webAddress(p.website);
      const social = distinct(p.links.flatMap((l) => webAddress(l) ?? []), linkKey);
      const aside = [...(p.website && !website ? [`Website: ${p.website}`] : []), ...p.links.filter((l) => !webAddress(l)), ...social.slice(CRM_LIMITS.links)];
      return {
        is: {
          name: p.name,
          email: email ?? null,
          otherEmails,
          phone: phone ?? "",
          otherPhones,
          website: website ?? "",
          social: social.slice(0, CRM_LIMITS.links),
          company: optional(p.company, "The company", LIMITS.title),
          role: optional(p.role, "The role", LIMITS.title),
          stage: p.stage ?? "lead",
          // What a file says can't mention anyone, or link to anything here.
          about: optional(outsideText([p.about, ...aside].filter(Boolean).join("\n")), "What's said about them", LIMITS.body),
          tags,
          custom,
        },
      };
    } catch (e) {
      if (e instanceof TeamError) return { why: e.message };
      throw e;
    }
  }

  const service = {
    async list(session: Session | null, query: { q?: string | undefined; stage?: string | undefined } = {}) {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select()
        .from(contacts)
        .where(and(ours(s), query.stage ? eq(contacts.stage, query.stage as ContactStage) : undefined, query.q?.trim() ? matching(query.q) : undefined))
        .orderBy(asc(contacts.name))
        .limit(500);
      return rows.map((c) => ({ ...c, ownerName: core.nameOf(s, c.ownerId) }));
    },

    /** Contacts as a view shows them. `tz` says which day it is for what's due. */
    async browse(session: Session | null, view: CrmView, o: { tz?: string | undefined; most?: number | undefined; ids?: string[] | undefined } = {}) {
      const s = core.allow(session, "viewer");
      const [rows, fields] = await Promise.all([
        db.select().from(contacts).where(and(ours(s), view.q ? matching(view.q) : undefined, o.ids ? inArray(contacts.id, o.ids.slice(0, CRM_LIMITS.several)) : undefined)).orderBy(asc(contacts.name)),
        crm.fieldsOf(db, s, "contact"),
      ]);
      const who = { me: s.user.id, today: dayOf(new Date(), validZone(o.tz)) };
      // Counted before the stage narrows it down, for the tabs.
      const any = rows.filter((c) => fitsCrmView(c, { ...view, stage: undefined }, fields, who));
      const stages = Object.fromEntries(CONTACT_STAGES.map((x) => [x, any.filter((c) => c.stage === x).length])) as Record<ContactStage, number>;
      const shown = sortCrm(view.stage ? any.filter((c) => c.stage === view.stage) : any, view, fields);
      return { rows: shown.slice(0, o.most ?? 500).map((c) => ({ ...c, ownerName: core.nameOf(s, c.ownerId) })), total: shown.length, all: any.length, stages, fields: fields as CrmField[] };
    },

    /** One contact. With the ID of one that was merged into another, that other one. */
    async get(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const contact = await find(db, s, id);
      if (!contact) throw notFound();
      const about = { kind: "contact", id: contact.id };
      const [history, linked] = await Promise.all([comments.history(s, about), core.linked(s, about)]);
      return { contact, history, linked };
    },

    /** Contacts for these addresses, by address. */
    async byEmail(session: Session | null, emails: string[]): Promise<Map<string, ContactRow>> {
      const s = core.allow(session, "viewer");
      const wanted = [...new Set(emails.map((e) => e.toLowerCase()))];
      if (!wanted.length) return new Map();
      const rows = await db.select().from(contacts).where(and(ours(s), withEmail(wanted)));
      return new Map(rows.flatMap((c) => emailsOf(c).filter((e) => wanted.includes(e)).map((e) => [e, c] as const)));
    },

    async create(session: Session | null, input: ContactInput): Promise<ContactRow> {
      const s = core.allow(session, "editor");
      const set = clean(s, input);
      try {
        return await db.transaction(async (tx) => {
          if (set.email) {
            await holdAddresses(tx, s);
            await mustBeFree(tx, s, emailsOf({ ...EMPTY, ...set }), []);
          }
          const all = { ...set, ...(await crm.clean(tx, s, "contact", input)) };
          const [row] = await tx.insert(contacts).values({ ...all, name: all.name!, search: searchText({ ...EMPTY, ...all }), id: newId("con"), workspaceId: s.workspaceId, createdBy: s.user.id }).returning();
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
      try {
        await db.transaction((tx) => change(tx, s, id, input));
      } catch (e) {
        throw isDuplicate(e) ? taken() : e;
      }
    },

    /** Sets the day to get in touch again, or with null takes it away. */
    async followUp(session: Session | null, id: string, on: string | null, tz?: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [row] = await tx.select({ id: contacts.id }).from(contacts).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        await crm.followUp(tx, s, { kind: "contact", id }, on, tz);
        await core.emit(tx, s, "contacts", id);
      });
    },

    /** Does the same to several. Each is done by itself, and the ones that couldn't be are listed with why. */
    async several(session: Session | null, ids: string[], what: CrmChange, tz?: string): Promise<CrmSeveral> {
      const s = core.allow(session, "editor");
      return crm.several(
        ids,
        async (all) => new Map((await db.select({ id: contacts.id, name: contacts.name }).from(contacts).where(and(ours(s), inArray(contacts.id, all)))).map((c) => [c.id, c.name])),
        (id) =>
          db.transaction(async (tx) => {
            if (what.remove) return removeOne(tx, s, id);
            const [row] = await tx.select({ tags: contacts.tags }).from(contacts).where(mine(s, id)).for("update");
            if (!row) throw notFound();
            const tags = what.addTag || what.takeTag ? [...row.tags.filter((t) => t.toLowerCase() !== what.takeTag?.toLowerCase()), ...(what.addTag ? [what.addTag] : [])] : undefined;
            if (tags || what.stage !== undefined || what.ownerId !== undefined) await change(tx, s, id, { tags, stage: what.stage, ownerId: what.ownerId });
            if (what.followUpOn !== undefined) await crm.followUp(tx, s, { kind: "contact", id }, what.followUpOn, tz);
            await core.emit(tx, s, "contacts", id);
          }),
      );
    },

    /** Contacts that are probably the same person: everyone's, or only those like `id`. */
    async duplicates(session: Session | null, id?: string): Promise<{ a: ContactRow; b: ContactRow; score: number; why: string[] }[]> {
      const s = core.allow(session, "viewer");
      const oldest = (where?: SQL) => db.select().from(contacts).where(and(ours(s), where)).orderBy(asc(contacts.createdAt), asc(contacts.id)).limit(CRM_LIMITS.rows * 4);
      if (!id) return findPairs((await oldest()).map(matchable)).map((p) => ({ ...p, a: p.a.of, b: p.b.of }));
      const [me] = await db.select().from(contacts).where(mine(s, id));
      const all = me ? nameWords(me.name) : [];
      const words = all.some((w) => w.length > 1) ? all.filter((w) => w.length > 1) : all;
      if (!me || !words.length) return [];
      // Without accents and such, as `nameWords` leaves them out.
      const plain = sql`lower(regexp_replace(normalize(${contacts.name}, NFKD), '[\\u0300-\\u036f''’.]', '', 'g'))`;
      // Without part of the name alike nobody is likely enough, so the rest needn't be read.
      const near = await oldest(and(ne(contacts.id, id), or(...words.map((w) => sql`${plain} like ${like(w)}`))));
      return createMatcher(near.map(matchable)).find(matchable(me)).slice(0, 5).map((m) => ({ a: me, b: m.with.of, score: m.score, why: m.why }));
    },

    /** Two contacts side by side, and what merging the second into the first would leave. Changes nothing. */
    async compare(session: Session | null, keepId: string, otherId: string): Promise<{ keep: ContactRow; other: ContactRow; result: Checked; why: string[] }> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(contacts).where(and(ours(s), inArray(contacts.id, [keepId, otherId])));
      const [keep, other] = [rows.find((r) => r.id === keepId), rows.find((r) => r.id === otherId)];
      if (!keep || !other || keep === other) throw notFound();
      return { keep, other, result: combine(keep, other, await crm.fieldsOf(db, s, "contact")), why: scoreMatch(matchable(keep), matchable(other)).why };
    },

    /**
     * Makes two contacts into one. The first keeps what it says, and gets what only the other has, with its
     * discussion, history, links and rows. The other's address leads to the first from then on.
     */
    async merge(session: Session | null, keepId: string, otherId: string): Promise<void> {
      const s = core.allow(session, "editor");
      if (keepId === otherId) throw new TeamError("invalid", "Choose two different contacts.");
      await db.transaction(async (tx) => {
        await holdAddresses(tx, s);
        // Always in the same order, so two people merging the same ones can't hold each other up.
        const rows = await tx.select().from(contacts).where(and(ours(s), inArray(contacts.id, [keepId, otherId]))).orderBy(asc(contacts.id)).for("update");
        const [keep, other] = [rows.find((r) => r.id === keepId), rows.find((r) => r.id === otherId)];
        if (!keep || !other) throw notFound();
        const result = combine(keep, other, await crm.fieldsOf(tx, s, "contact"));
        if (emailsOf(result).length > CRM_LIMITS.methods || phonesOf(result).length > CRM_LIMITS.methods || result.social.length > CRM_LIMITS.links || result.tags.length > CRM_LIMITS.tags) throw new TeamError("invalid", "Together they have too many addresses, numbers, links or tags for one contact. Take some away first.");
        if (result.about.length > LIMITS.body) throw new TeamError("invalid", "Together, what's said about them is too long. Shorten one first.");
        await repoint(tx, s, otherId, keepId);
        // The other goes first, as an address can only be on one.
        await tx.delete(contacts).where(eq(contacts.id, otherId));
        await tx.insert(mergedContacts).values({ id: otherId, workspaceId: s.workspaceId, intoId: keepId, mergedBy: s.user.id });
        const follow = !keep.followUpOn && other.followUpOn ? { followUpOn: other.followUpOn, followUpAt: other.followUpAt, followUpBy: other.followUpBy, followUpGivenAt: other.followUpGivenAt } : {};
        await tx.update(contacts).set({ ...result, ...follow, ownerId: keep.ownerId ?? other.ownerId, search: searchText(result), createdAt: keep.createdAt < other.createdAt ? keep.createdAt : other.createdAt, updatedAt: new Date() }).where(eq(contacts.id, keepId));
        const about = { kind: "contact", id: keepId };
        if (result.about !== keep.about) await core.recordText(tx, s, about, result.about, about, true);
        await core.log(tx, s, about, "merged", { from: other.name });
        for (const id of [keepId, otherId]) await core.emit(tx, s, "contacts", id);
        await core.emit(tx, s, "databases");
      });
    },

    /**
     * Adds the people in a CSV or vCard file. Whoever is probably here already is listed, and only added or filled in
     * if `choices` says so. With `preview`, it says what would happen and changes nothing.
     */
    async importFile(session: Session | null, input: { bytes: Uint8Array; preview?: boolean | undefined; choices?: ImportChoices | undefined }): Promise<ImportReport> {
      const s = core.allow(session, "editor");
      if (input.bytes.byteLength > CRM_LIMITS.import) throw new TeamError("invalid", `That file is too big. It can be up to ${CRM_LIMITS.import / 1_000_000} MB.`);
      const text = csvText(input.bytes).replaceAll("\0", "");
      const isCard = /^\ufeff?\s*BEGIN:VCARD/i.test(text);
      const table = isCard ? null : parseCsv(text);
      if (!isCard && !table) throw new TeamError("invalid", "That doesn't read as a CSV file: a quotation mark is never closed.");
      return db.transaction(async (tx) => {
        await holdAddresses(tx, s);
        await crm.oneAtATime(tx, s, "crm-fields");
        const fields = await crm.fieldsOf(tx, s, "contact");
        const read = isCard ? contactsFromVCards(text) : contactsFromTable(table!, fields);
        if ("problem" in read) throw new TeamError("invalid", read.problem);
        if (read.people.length > CRM_LIMITS.rows) throw new TeamError("invalid", `Import ${CRM_LIMITS.rows.toLocaleString("en-GB")} people at a time at most. That file has ${read.people.length.toLocaleString("en-GB")}.`);

        // Held before they're read, so nothing that's changed about them meanwhile is lost.
        const filling = Object.values(input.choices ?? {}).flatMap((c) => (typeof c === "object" ? [c.fill] : []));
        if (filling.length && !input.preview) await tx.select({ id: contacts.id }).from(contacts).where(and(ours(s), inArray(contacts.id, filling))).orderBy(asc(contacts.id)).for("update");
        const here = await tx.select().from(contacts).where(ours(s));
        type Known = Checked & { id: string | null; row?: number };
        const matcher = createMatcher(here.map((c) => matchable<Known>(c)));
        const byId = new Map(here.map((c) => [c.id, c]));
        const emails = new Set(here.flatMap(emailsOf));
        const known = await crm.tagsOf(tx, s, "contact");
        const report: ImportReport = { added: 0, filled: 0, skipped: [], duplicates: [], ignored: read.ignored };
        const add: Checked[] = [];
        const fill = new Map<string, Checked>();
        for (const p of read.people) {
          const got = fromFile(p, fields, known);
          if ("why" in got) {
            report.skipped.push({ row: p.row, name: p.name, why: got.why });
            continue;
          }
          const best: Match<ReturnType<typeof matchable<Known>>> | undefined = matcher.find(matchable(got.is))[0];
          const canAdd = !emailsOf(got.is).some((e) => emails.has(e));
          const choice = input.choices?.[p.row];
          // Only who it was shown to be like. If that's someone else by now, it's for a person to look at again.
          if (best && typeof choice === "object" && choice.fill === best.with.of.id) {
            const id = choice.fill;
            const before = fill.get(id) ?? byId.get(id)!;
            const all = combine(before, got.is, fields);
            // Someone else may have one of the addresses, and there's only room for so many.
            const mine = new Set(emailsOf(before));
            const free = emailsOf(all).filter((e) => mine.has(e) || !emails.has(e)).slice(0, CRM_LIMITS.methods);
            const next: Checked = { ...all, email: free[0] ?? null, otherEmails: free.slice(1), otherPhones: all.otherPhones.slice(0, CRM_LIMITS.methods - 1), social: all.social.slice(0, CRM_LIMITS.links), tags: all.tags.slice(0, CRM_LIMITS.tags), about: all.about.length > LIMITS.body ? before.about : all.about };
            for (const e of free) emails.add(e);
            fill.set(id, next);
            matcher.add(matchable<Known>({ ...next, id }));
            continue;
          }
          if (best && !(choice === "add" && canAdd)) {
            const { of } = best.with;
            report.duplicates.push({ row: p.row, name: got.is.name, like: { id: of.id, name: of.name, ...(of.row ? { row: of.row } : {}) }, why: best.why, canAdd });
            continue;
          }
          if (!canAdd) {
            report.skipped.push({ row: p.row, name: got.is.name, why: "Another contact already has that email address." });
            continue;
          }
          add.push(got.is);
          for (const e of emailsOf(got.is)) emails.add(e);
          matcher.add(matchable<Known>({ ...got.is, id: null, row: p.row }));
        }
        report.added = add.length;
        report.filled = fill.size;
        if (input.preview) return report;

        const now = new Date();
        const rows = add.map((c) => ({ ...c, search: searchText(c), id: newId("con"), workspaceId: s.workspaceId, createdBy: s.user.id, createdAt: now, updatedAt: now }));
        for (let i = 0; i < rows.length; i += 500) {
          const some = rows.slice(i, i + 500);
          await tx.insert(contacts).values(some);
          await tx.insert(activity).values(some.map((r) => ({ id: newId("act"), workspaceId: s.workspaceId, kind: "contact", entityId: r.id, at: now, actorId: s.user.id, type: "created", detail: {} })));
        }
        for (const [id, c] of fill) await tx.update(contacts).set({ ...c, search: searchText(c), updatedAt: now }).where(eq(contacts.id, id));
        await core.emit(tx, s, "contacts");
        return report;
      });
    },

    /** The contacts a view shows, or the ones chosen, as a file. */
    async exportFile(session: Session | null, format: "csv" | "vcf", view: CrmView, o: { tz?: string | undefined; ids?: string[] | undefined } = {}): Promise<{ name: string; mime: string; text: string }> {
      const { rows, fields } = await service.browse(session, view, { ...o, most: Infinity });
      const people = rows.map((c) => ({ ...c, emails: emailsOf(c), phones: phonesOf(c), links: c.social, about: outsideText(c.about) }));
      return format === "vcf" ? { name: "contacts.vcf", mime: "text/vcard", text: contactsToVCards(people) } : { name: "contacts.csv", mime: "text/csv", text: contactsToCsv(people, fields) };
    },

    async comment(session: Session | null, id: string, body: string, parentId?: string) {
      const s = core.allow(session, "viewer");
      const [row] = await db.select().from(contacts).where(mine(s, id));
      if (!row) throw notFound();
      return comments.add(s, { kind: "contact", id }, body, [row.ownerId], "contacts", undefined, { parentId });
    },

    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction((tx) => removeOne(tx, s, id));
    },
  };
  return service;
}
