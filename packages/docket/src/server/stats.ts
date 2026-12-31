/**
 * How far people get with a form: counts by day and version, and nothing else.
 * There's no record of a visit, a visitor, an address or an answer to keep.
 */
import type { Auth, Session } from "@platform/auth";
import type { Database } from "@platform/db";
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { peopleOf } from "../engine/people";
import { indexForm } from "../schema/structure";
import { formStats, forms, formVersions } from "./db/schema";
import { FormError } from "./forms";

const seconds = z.number().min(0).nullable();
const eventSchema = z.union([z.tuple([z.enum(["view", "start"])]), z.tuple([z.enum(["page", "leave", "back"]), z.string().max(100)]), z.tuple([z.literal("submit"), seconds])]);
export const visitSchema = z.strictObject({ version: z.int().min(1).max(2 ** 31 - 1), events: z.array(eventSchema).min(1).max(20) });

/** Longer than this from the first answer to sending, and they were doing something else. */
const LONGEST_S = 4 * 3600;

export interface InsightsQuery {
  version?: number | undefined;
  /** Days, "2026-01-31", in UTC. Both included. */
  from?: string | undefined;
  to?: string | undefined;
}

export interface Insights {
  views: number;
  starts: number;
  submits: number;
  /** From first answer to sending, on average, of those it's known for. */
  seconds: number | null;
  /** In the form's order. `title` is the latest version's. */
  pages: { id: string; title: string; count: number }[];
  /** Where people stopped: the last question they touched before they left. In the form's order. */
  leaves: { id: string; label: string; page: string; count: number }[];
  versions: number[];
}

/** Whether a browser asks not to be counted, by Global Privacy Control or Do Not Track. */
export const asksNotToBeCounted = (h: { get(name: string): string | null }): boolean => h.get("sec-gpc") === "1" || h.get("dnt") === "1";

export function createStats({ db, auth, now = () => new Date() }: { db: Database; auth: Auth; now?: (() => Date) | undefined }) {
  return {
    /** Counts what a page reports. Anything about a page or question that version doesn't have is left out. */
    async count(formId: string, input: unknown): Promise<void> {
      const parsed = visitSchema.safeParse(input);
      if (!parsed.success) return;
      const { version, events } = parsed.data;
      const [row] = await db.select({ definition: formVersions.definition }).from(formVersions).where(and(eq(formVersions.formId, formId), eq(formVersions.version, version)));
      // Settings from before there was this one don't have it.
      if (!row || row.definition.settings.analytics?.enabled === false) return;
      const { fields } = indexForm(row.definition);
      const pages = new Set(row.definition.pages.map((p) => p.id));

      const add = new Map<string, number>();
      const bump = (metric: string, key = "", by = 1) => add.set(`${metric} ${key}`, (add.get(`${metric} ${key}`) ?? 0) + by);
      for (const [type, about] of events) {
        if (type === "view" || type === "start") bump(type);
        else if (type === "submit") {
          bump("submit");
          if (typeof about === "number" && about <= LONGEST_S) {
            bump("timed");
            bump("seconds", "", Math.round(about));
          }
        } else if (type === "page") pages.has(about as string) && bump("page", about as string);
        else if (fields.has(about as string)) bump("leave", about as string, type === "leave" ? 1 : -1);
      }
      const day = now().toISOString().slice(0, 10);
      const rows = [...add].filter(([, n]) => n !== 0).map(([k, count]) => ({ formId, version, day, metric: k.slice(0, k.indexOf(" ")), key: k.slice(k.indexOf(" ") + 1), count }));
      // In one order, so that two at once don't wait for each other.
      rows.sort((a, b) => (a.metric + a.key < b.metric + b.key ? -1 : 1));
      if (!rows.length) return;
      await db
        .insert(formStats)
        .values(rows)
        .onConflictDoUpdate({ target: [formStats.formId, formStats.version, formStats.day, formStats.metric, formStats.key], set: { count: sql`${formStats.count} + excluded.count` } });
    },

    async insights(session: Session | null, formId: string, { version, from, to }: InsightsQuery = {}): Promise<Insights> {
      auth.requireWorkspaceRole(session, session?.workspaceId ?? "", "viewer");
      const [form] = await db.select({ id: forms.id }).from(forms).where(and(eq(forms.id, formId), eq(forms.workspaceId, session!.workspaceId)));
      if (!form) throw new FormError("not_found", "That form doesn't exist, or it's in another workspace.");
      const [versions, rows] = await Promise.all([
        db.select({ version: formVersions.version, definition: formVersions.definition }).from(formVersions).where(eq(formVersions.formId, formId)).orderBy(sql`${formVersions.version} desc`),
        db
          .select({ metric: formStats.metric, key: formStats.key, count: sql<number>`sum(${formStats.count})::int` })
          .from(formStats)
          .where(and(eq(formStats.formId, formId), version ? eq(formStats.version, version) : undefined, from ? gte(formStats.day, from) : undefined, to ? lte(formStats.day, to) : undefined))
          .groupBy(formStats.metric, formStats.key),
      ]);
      const of = (metric: string, key = "") => Math.max(0, rows.find((r) => r.metric === metric && r.key === key)?.count ?? 0);
      const timed = of("timed");
      const out: Insights = { views: of("view"), starts: of("start"), submits: of("submit"), seconds: timed ? Math.round(of("seconds") / timed) : null, pages: [], leaves: [], versions: versions.map((v) => v.version) };
      // The latest version's order and words, then what only older ones had.
      const done = new Set<string>();
      for (const { definition } of versions.filter((v) => !version || v.version === version)) {
        // Only the first of several people is counted.
        const [first] = peopleOf(definition);
        definition.pages.forEach((p, i) => {
          if (first && !p.sections.some((s) => first.sections.includes(s.id))) return;
          if (done.has(`page ${p.id}`)) return;
          done.add(`page ${p.id}`);
          const count = of("page", p.id);
          if (count || definition === versions[0]!.definition || version) out.pages.push({ id: p.id, title: p.title || `Page ${i + 1}`, count });
        });
        for (const { field, page } of indexForm(definition).fields.values()) {
          if (done.has(field.id)) continue;
          done.add(field.id);
          const count = of("leave", field.id);
          if (count) out.leaves.push({ id: field.id, label: ("label" in field && field.label) || field.id, page: page.title || `Page ${definition.pages.indexOf(page) + 1}`, count });
        }
      }
      return out;
    },
  };
}
export type Stats = ReturnType<typeof createStats>;
