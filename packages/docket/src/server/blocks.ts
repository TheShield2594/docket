/** Sections kept for use in any of the workspace's forms. A form gets a copy, so changing a block changes no form. */
import type { Auth, Session } from "@platform/auth";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { sectionSchema, type Section } from "../schema/form";
import { blocks, type BlockRow } from "./db/schema";
import { FormError } from "./forms";

export const blockSchema = z.strictObject({
  name: z.string().trim().min(1, "Give the block a name.").max(100, "A block's name can be up to 100 characters."),
  description: z.string().trim().max(500, "A block's description can be up to 500 characters.").default(""),
  section: sectionSchema.refine((s) => s.fields.length > 0, "A block needs at least one question."),
});
export type BlockInput = z.input<typeof blockSchema>;
const MOST = 500;

const read = <T>(r: z.ZodSafeParseResult<T>): T => {
  if (r.success) return r.data;
  // Our own words where there are some. Otherwise the shape is wrong, which the builder shows better.
  const known = r.error.issues.find((i) => i.path[0] !== "section" || i.path.length === 1);
  throw new FormError("invalid_definition", known?.message ?? "Something in the section isn't finished. Fix the problems shown, then try again.");
};
const same = (a: Section, b: Section) => JSON.stringify(sectionSchema.parse(a)) === JSON.stringify(sectionSchema.parse(b));

export function createBlocks({ db, auth }: { db: Database; auth: Auth }) {
  const allow = (session: Session | null, role: "viewer" | "editor"): Session => {
    auth.requireWorkspaceRole(session, session?.workspaceId ?? "", role);
    return session!;
  };
  const mine = (s: Session, id: string) => and(eq(blocks.id, id), eq(blocks.workspaceId, s.workspaceId));
  const gone = () => new FormError("not_found", "That block doesn't exist any more.");

  return {
    async list(session: Session | null): Promise<BlockRow[]> {
      const s = allow(session, "viewer");
      return db.select().from(blocks).where(eq(blocks.workspaceId, s.workspaceId)).orderBy(asc(sql`lower(${blocks.name})`), asc(blocks.id));
    },
    async get(session: Session | null, id: string): Promise<BlockRow> {
      const [row] = await db.select().from(blocks).where(mine(allow(session, "viewer"), id));
      if (!row) throw gone();
      return row;
    },
    async create(session: Session | null, input: BlockInput): Promise<BlockRow> {
      const s = allow(session, "editor");
      const values = read(blockSchema.safeParse(input));
      if ((await db.$count(blocks, eq(blocks.workspaceId, s.workspaceId))) >= MOST) throw new FormError("invalid", `A workspace can keep ${MOST} blocks. Delete one first.`);
      const [row] = await db.insert(blocks).values({ id: newId("blk"), workspaceId: s.workspaceId, createdBy: s.user.id, ...values }).returning();
      return row!;
    },
    async rename(session: Session | null, id: string, input: Pick<BlockInput, "name" | "description">): Promise<void> {
      const s = allow(session, "editor");
      const values = read(blockSchema.omit({ section: true }).safeParse(input));
      if (!(await db.update(blocks).set({ ...values, updatedAt: new Date() }).where(mine(s, id)).returning({ id: blocks.id })).length) throw gone();
    },
    /** Changes what's in it, unless someone else has since `updatedAt`. */
    async saveSection(session: Session | null, id: string, input: unknown, updatedAt: string): Promise<BlockRow> {
      const s = allow(session, "editor");
      const section = read(blockSchema.pick({ section: true }).safeParse({ section: input })).section;
      const [row] = await db
        .update(blocks)
        .set({ section, updatedAt: new Date() })
        .where(and(mine(s, id), sql`date_trunc('milliseconds', ${blocks.updatedAt}) = ${new Date(updatedAt).toISOString()}::timestamptz`))
        .returning();
      if (row) return row;
      if (!(await db.$count(blocks, mine(s, id)))) throw gone();
      throw new FormError("stale", "Someone else changed this block since you opened it. Reload to see their changes.");
    },
    async remove(session: Session | null, id: string): Promise<void> {
      await db.delete(blocks).where(mine(allow(session, "editor"), id));
    },

    /** The workspace's blocks as they go in an exported form's file. */
    async exportAll(session: Session | null): Promise<z.output<typeof blockSchema>[]> {
      return (await this.list(session)).map(({ name, description, section }) => ({ name, description, section: sectionSchema.parse(section) }));
    },
    /** Adds the blocks in a file, but not ones that are here already. Returns how many. */
    async importAll(session: Session | null, input: unknown): Promise<number> {
      allow(session, "editor");
      const all = z.array(blockSchema).max(MOST).safeParse(input);
      if (!all.success) throw new FormError("invalid_definition", "The blocks in that file aren't in the right shape, so nothing was imported.");
      const here = await this.list(session);
      let added = 0;
      for (const b of all.data) {
        if (here.some((h) => h.name === b.name && same(h.section, b.section))) continue;
        here.push(await this.create(session, b));
        added++;
      }
      return added;
    },
  };
}
export type Blocks = ReturnType<typeof createBlocks>;
