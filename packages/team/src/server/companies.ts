/**
 * Companies, and everything to do with one in a single place. Who belongs to a
 * company is worked out from addresses, so there's nothing to keep up to date.
 *
 * Everyone sees companies and contacts. The mail, messages and files shown with
 * them are looked up as whoever is asking, so nothing private shows to others.
 * Deals and fields of a team's own are rows in databases that link here.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { CONTACT_STAGE_LABEL, CONTACT_STAGES, LIMITS, type ContactStage, type EntityRef } from "../model";
import { outsideText } from "../text/index";
import type { Comments } from "./comments";
import { like, optional, required, TeamError, type Core, type Pointer } from "./core";
import type { createDatabases } from "./databases";
import { companies, contacts, eventGuests, events, type CompanyRow, type ContactRow } from "./db/schema";
import type { createMail } from "./mail/index";

export interface CompanyInput {
  name: string;
  domain?: string | undefined;
  stage?: string | undefined;
  ownerId?: string | null | undefined;
  about?: string | undefined;
}

/** Everything to do with some people, as one person may see it. */
export interface Around {
  threads: Awaited<ReturnType<ReturnType<typeof createMail>["service"]["withPeople"]>>;
  /** There are more conversations than were asked for. */
  more: boolean;
  /** Files that came or went by mail. */
  attachments: Awaited<ReturnType<ReturnType<typeof createMail>["service"]["filesIn"]>>;
  files: EntityRef[];
  tasks: EntityRef[];
  messages: EntityRef[];
  /** Rows of databases that link here: deals, and anything else a team keeps. */
  records: Awaited<ReturnType<ReturnType<typeof createDatabases>["facts"]>>;
  /** Anything else: notes, events and so on. */
  others: EntityRef[];
}

/** Addresses here say nothing about where someone works. */
const PROVIDERS = new Set(
  "gmail.com googlemail.com outlook.com outlook.co.uk hotmail.com hotmail.co.uk hotmail.fr hotmail.de live.com live.co.uk msn.com yahoo.com yahoo.co.uk yahoo.fr yahoo.de ymail.com rocketmail.com icloud.com me.com mac.com aol.com proton.me protonmail.com pm.me fastmail.com fastmail.fm hey.com zoho.com zohomail.com tutanota.com tuta.com gmx.com gmx.net gmx.de web.de t-online.de freenet.de mail.com mail.ru yandex.ru yandex.com qq.com 163.com 126.com sina.com naver.com daum.net btinternet.com sky.com virginmedia.com talktalk.net ntlworld.com orange.fr wanadoo.fr free.fr laposte.net sfr.fr libero.it virgilio.it comcast.net verizon.net att.net sbcglobal.net cox.net bigpond.com optusnet.com.au shaw.ca rogers.com ziggo.nl kpnmail.nl bluewin.ch seznam.cz wp.pl o2.pl interia.pl".split(" "),
);
const DOMAIN = /^(?=.{3,253}$)(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+[\p{L}\p{N}-]{2,63}$/u;
/** Conversations looked through for what's linked to them. */
const MOST = 500;

export function createCompanies(core: Core, comments: Comments, { mail, databases }: { mail: Pick<ReturnType<typeof createMail>["service"], "withPeople" | "filesIn">; databases: Pick<ReturnType<typeof createDatabases>, "facts"> }) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That company doesn't exist, or it's in another workspace.");
  const mine = (s: Session, id: string) => and(eq(companies.id, id), eq(companies.workspaceId, s.workspaceId));
  const ref = (c: CompanyRow): EntityRef => ({ kind: "company", id: c.id, title: c.name, detail: c.domain ?? "Company", href: `/contacts/companies/${c.id}` });
  const matching = (q: string) => or(ilike(companies.name, like(q)), ilike(companies.domain, like(q)));
  const domainOf = sql<string>`split_part(${contacts.email}, '@', 2)`;
  const sameName = (a: SQL | typeof contacts.company, b: string) => sql`lower(${a}) = lower(${b})`;

  core.register({
    kind: "company",
    resolve: async (tx, s, ids) => (await tx.select().from(companies).where(and(eq(companies.workspaceId, s.workspaceId), inArray(companies.id, ids)))).map(ref),
    search: async (s, q, limit) => (await db.select().from(companies).where(and(eq(companies.workspaceId, s.workspaceId), matching(q))).orderBy(desc(companies.updatedAt)).limit(limit)).map(ref),
    async read(tx, s, id) {
      const [c] = await tx.select().from(companies).where(mine(s, id));
      if (!c) return null;
      const people = (await peopleAt(s, c)).map((p) => (p.role ? `${p.name} (${p.role})` : p.name));
      const facts = { Domain: c.domain, Stage: CONTACT_STAGE_LABEL[c.stage], People: people.join(", ") };
      return { text: [c.name, ...Object.entries(facts).flatMap(([k, v]) => (v ? [`${k}: ${v}`] : [])), "", outsideText(c.about)].join("\n").trim() };
    },
  });

  function clean(s: Session, input: Partial<CompanyInput>): Partial<CompanyRow> {
    const set: Partial<CompanyRow> = {};
    if (input.name !== undefined) set.name = required(input.name, "The name", LIMITS.title);
    if (input.domain !== undefined) {
      // However it was copied: an address, or a website's.
      const domain = input.domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "").replace(/^.*@/, "").replace(/^www\./, "").replace(/\.$/, "");
      if (domain && !DOMAIN.test(domain)) throw new TeamError("invalid", "Give the part of their email addresses after the @, such as acme.org.");
      if (PROVIDERS.has(domain)) throw new TeamError("invalid", `Anyone can have an address at ${domain}, so it can't stand for one company. Leave it empty, and give its name as the company on each contact.`);
      set.domain = domain || null;
    }
    if (input.about !== undefined) set.about = optional(input.about, "The description", LIMITS.body);
    if (input.stage !== undefined) {
      if (!(CONTACT_STAGES as readonly string[]).includes(input.stage)) throw new TeamError("invalid", `"${input.stage}" isn't a stage.`);
      set.stage = input.stage as ContactStage;
    }
    if (input.ownerId !== undefined) set.ownerId = core.mustBeMember(s, input.ownerId || null);
    return set;
  }
  const taken = () => new TeamError("conflict", "There's already a company with that domain.");
  const isDuplicate = (e: unknown): boolean => {
    for (let x = e as { code?: string; cause?: unknown } | undefined; x; x = x.cause as typeof x) if (x.code === "23505") return true;
    return false;
  };

  /** Contacts with an address at the company's domain, or its name as their company. */
  const peopleAt = (s: Session, c: Pick<CompanyRow, "name" | "domain">): Promise<ContactRow[]> =>
    db
      .select()
      .from(contacts)
      .where(and(eq(contacts.workspaceId, s.workspaceId), or(c.domain ? eq(domainOf, c.domain) : undefined, sameName(contacts.company, c.name))))
      .orderBy(asc(contacts.name))
      .limit(500);

  async function around(s: Session, about: Pointer[], who: { addresses: string[]; domain: string | null }, limit: number): Promise<Around> {
    const addresses = who.addresses.map((a) => a.toLowerCase());
    const guest = or(addresses.length ? inArray(eventGuests.email, addresses) : undefined, who.domain ? eq(sql`split_part(${eventGuests.email}, '@', 2)`, who.domain) : undefined);
    const [threads, meetings] = await Promise.all([
      mail.withPeople(s, { addresses, domain: who.domain }, Math.max(MOST, limit + 1)),
      guest ? db.selectDistinct({ id: events.id, startsAt: events.startsAt }).from(eventGuests).innerJoin(events, eq(events.id, eventGuests.eventId)).where(and(eq(events.workspaceId, s.workspaceId), guest)).orderBy(desc(events.startsAt)).limit(100) : [],
    ]);
    const conversations = threads.map((t) => ({ kind: "thread", id: t.id }));
    const [linked, invited, attachments] = await Promise.all([core.linkedToAny(s, [...about, ...conversations]), core.resolve(s, meetings.map((m) => ({ kind: "event", id: m.id }))), mail.filesIn(s, threads.map((t) => t.id))]);
    const all = [...new Map([...linked, ...invited.values()].map((r) => [r.href, r])).values()];
    const of = (...kinds: string[]) => all.filter((r) => kinds.includes(r.kind));
    return {
      threads: threads.slice(0, limit),
      more: threads.length > limit,
      attachments,
      files: of("file"),
      tasks: of("task"),
      messages: of("message", "channel"),
      records: await databases.facts(s, of("row").map((r) => r.id), about[0]!),
      others: all.filter((r) => !["file", "task", "message", "channel", "row"].includes(r.kind)),
    };
  }

  return {
    async list(session: Session | null, query: { q?: string | undefined } = {}) {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(companies).where(and(eq(companies.workspaceId, s.workspaceId), query.q?.trim() ? matching(query.q) : undefined)).orderBy(asc(sql`lower(${companies.name})`)).limit(500);
      return rows.map((c) => ({ ...c, ownerName: core.nameOf(s, c.ownerId) }));
    },

    /** Domains several contacts, or one, have an address at, and no company stands for yet. The most used come first. */
    async suggestions(session: Session | null, limit = 10): Promise<{ domain: string; name: string; people: number }[]> {
      const s = core.allow(session, "viewer");
      const n = sql<number>`count(*)::int`;
      const rows = await db
        .select({ domain: domainOf, name: sql<string | null>`mode() WITHIN GROUP (ORDER BY nullif(${contacts.company}, ''))`, people: n })
        .from(contacts)
        .leftJoin(companies, and(eq(companies.workspaceId, contacts.workspaceId), eq(companies.domain, domainOf)))
        .where(and(eq(contacts.workspaceId, s.workspaceId), isNotNull(contacts.email), isNull(companies.id), sql`${domainOf} NOT IN (${sql.join([...PROVIDERS].map((p) => sql`${p}`), sql`, `)})`))
        .groupBy(domainOf)
        .orderBy(desc(n), asc(domainOf))
        .limit(limit);
      return rows.map((r) => ({ ...r, name: r.name || r.domain }));
    },

    async name(session: Session | null, id: string): Promise<string> {
      const s = core.allow(session, "viewer");
      const [c] = await db.select({ name: companies.name }).from(companies).where(mine(s, id));
      if (!c) throw notFound();
      return c.name;
    },

    async get(session: Session | null, id: string, o: { mail?: number | undefined } = {}) {
      const s = core.allow(session, "viewer");
      const [company] = await db.select().from(companies).where(mine(s, id));
      if (!company) throw notFound();
      const about = { kind: "company", id };
      const people = await peopleAt(s, company);
      const [history, everything] = await Promise.all([
        comments.history(s, about),
        around(s, [about, ...people.map((p) => ({ kind: "contact", id: p.id }))], { addresses: people.flatMap((p) => (p.email ? [p.email] : [])), domain: company.domain }, o.mail ?? 20),
      ]);
      return { company, people, history, around: everything };
    },

    /** Everything to do with one contact, and the company they're at. */
    async aroundContact(session: Session | null, contactId: string, o: { mail?: number | undefined } = {}): Promise<{ company: CompanyRow | null; around: Around; suggested: string | null }> {
      const s = core.allow(session, "viewer");
      const [c] = await db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, s.workspaceId)));
      if (!c) throw new TeamError("not_found", "That contact doesn't exist, or it's in another workspace.");
      const domain = c.email?.split("@")[1] ?? "";
      const [found, everything] = await Promise.all([
        db.select().from(companies).where(and(eq(companies.workspaceId, s.workspaceId), or(eq(companies.domain, domain), c.company ? sameName(sql`${companies.name}`, c.company) : undefined))),
        around(s, [{ kind: "contact", id: c.id }], { addresses: c.email ? [c.email] : [], domain: null }, o.mail ?? 20),
      ]);
      const company = found.find((x) => x.domain === domain) ?? found[0] ?? null;
      return { company, around: everything, suggested: !company && domain && !PROVIDERS.has(domain) ? domain : null };
    },

    async create(session: Session | null, input: CompanyInput): Promise<CompanyRow> {
      const s = core.allow(session, "editor");
      const set = clean(s, input);
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx.insert(companies).values({ ...set, name: set.name!, id: newId("cmp"), workspaceId: s.workspaceId, createdBy: s.user.id }).returning();
          const about = { kind: "company", id: row!.id };
          await core.log(tx, s, about, "created");
          await core.recordText(tx, s, about, row!.about);
          await core.emit(tx, s, "contacts", row!.id);
          return row!;
        });
      } catch (e) {
        throw isDuplicate(e) ? taken() : e;
      }
    },

    async update(session: Session | null, id: string, input: Partial<CompanyInput>): Promise<void> {
      const s = core.allow(session, "editor");
      const set = clean(s, input);
      try {
        await db.transaction(async (tx) => {
          const [row] = await tx.select().from(companies).where(mine(s, id)).for("update");
          if (!row) throw notFound();
          await tx.update(companies).set({ ...set, updatedAt: new Date() }).where(eq(companies.id, id));
          const about = { kind: "company", id };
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
      const [row] = await db.select().from(companies).where(mine(s, id));
      if (!row) throw notFound();
      return comments.add(s, { kind: "company", id }, body, [row.ownerId], "contacts", undefined, { parentId });
    },

    /** Deletes the company and its discussion. The people at it, and their mail, stay. */
    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(companies).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        if (row.createdBy !== s.user.id) core.allow(s, "admin");
        await comments.removeAll(tx, { kind: "company", id });
        await core.forget(tx, "company", [id]);
        await tx.delete(companies).where(eq(companies.id, id));
        await core.emit(tx, s, "contacts", id);
      });
    },
  };
}
