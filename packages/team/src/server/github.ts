/**
 * Pull requests people link to, and how they're going. Off until an admin turns
 * it on, and until then GitHub is never contacted. Only the worker asks, on its
 * own schedule: opening a page or writing a link never waits for GitHub.
 *
 * Everyone in the workspace can see the title and state of what's linked to,
 * including in repositories only the token can read. Guests never can.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, eq, exists, inArray, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import type { EntityRef, PullChecks, PullState } from "../model";
import { findPulls, pullHref, pullName, readPull } from "../pulls";
import { GITHUB } from "./comments";
import { TeamError, type Core, type Tx } from "./core";
import { activity, comments, github, links, pulls, tasks, type PullRow } from "./db/schema";
import type { SecretBox } from "./mail/secret";
import { addNextOccurrence, moveReminders, taskAudience, visibleTasks } from "./tasks";

const API = "https://api.github.com";
const MINUTE = 60_000;

export interface GitHubSettings {
  enabled: boolean;
  hasToken: boolean;
  completeOnMerge: boolean;
  lastError: string | null;
}
export interface TaskPull {
  id: string;
  ref: EntityRef;
  /** Added by hand, so it can be taken off by hand. Others come from what's written. */
  attached: boolean;
}

const STATE: Record<PullState, string> = { unknown: "Not checked yet", missing: "Can't be read", open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };
const CHECKS: Record<PullChecks, string> = { none: "", pending: ", checks running", passing: ", checks passed", failing: ", checks failed" };
const isOver = (s: PullState) => s === "merged" || s === "closed";

/** GitHub is too busy for us, or doesn't know us: everything waits, not just one pull request. */
class Held extends Error {
  constructor(
    readonly until: Date,
    message: string,
  ) {
    super(message);
  }
}
interface Now {
  title: string;
  author: string | null;
  state: PullState;
  checks: PullChecks;
}

export function createGitHub(core: Core, o: { secrets: SecretBox; fetch?: typeof fetch | undefined }) {
  const { db } = core;
  const get = o.fetch ?? fetch;
  const context = (workspaceId: string) => `github:${workspaceId}`;
  const refOf = (p: PullRow): EntityRef => {
    const done = isOver(p.state);
    return { kind: "pull", id: p.id, title: p.title ? `${pullName(p.id)} ${p.title}` : pullName(p.id), detail: STATE[p.state] + (done ? "" : CHECKS[p.checks]), href: pullHref(p.id), done, pull: { state: p.state, checks: p.checks } };
  };

  async function record(tx: Tx, s: Session, ids: string[]): Promise<void> {
    await tx.insert(pulls).values([...ids].sort().map((id) => ({ workspaceId: s.workspaceId, id }))).onConflictDoNothing();
  }
  core.register({
    kind: "pull",
    resolve: async (tx, s, ids) => (await tx.select().from(pulls).where(and(eq(pulls.workspaceId, s.workspaceId), inArray(pulls.id, ids)))).map(refOf),
    find: findPulls,
    found: record,
  });

  /** Asks GitHub for one thing. Null when there's no such thing, or not for this token. */
  async function ask(token: string | null, path: string, now: Date): Promise<unknown> {
    const res = await get(`${API}${path}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "docket", "X-GitHub-Api-Version": "2022-11-28", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return res.json();
    await res.body?.cancel();
    if (res.status === 401) throw new Held(new Date(now.getTime() + 60 * MINUTE), "GitHub doesn't accept the token. It may have expired.");
    const wait = Number(res.headers.get("retry-after"));
    if (res.status === 429 || (res.status === 403 && (wait || res.headers.get("x-ratelimit-remaining") === "0"))) {
      const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
      const until = wait ? now.getTime() + wait * 1000 : reset > now.getTime() ? reset : now.getTime() + 10 * MINUTE;
      throw new Held(new Date(Math.min(until, now.getTime() + 120 * MINUTE)), "GitHub is limiting how often it can be asked. It's asked again once that's over.");
    }
    if ([403, 404, 410, 451].includes(res.status)) return null;
    throw new Error(`GitHub answered ${res.status}.`);
  }

  async function checksOf(token: string | null, repo: string, sha: string, now: Date): Promise<PullChecks> {
    let [pending, passed] = [false, false];
    const status = (await ask(token, `/repos/${repo}/commits/${sha}/status?per_page=100`, now)) as { state?: string; total_count?: number } | null;
    if (status?.total_count) {
      if (status.state === "failure" || status.state === "error") return "failing";
      if (status.state === "pending") pending = true;
      else passed = true;
    }
    for (let page = 1; page <= 5; page++) {
      const runs = (await ask(token, `/repos/${repo}/commits/${sha}/check-runs?per_page=100&page=${page}`, now)) as { total_count: number; check_runs: { status: string; conclusion: string | null }[] } | null;
      for (const r of runs?.check_runs ?? []) {
        if (r.status !== "completed") pending = true;
        else if (["success", "neutral", "skipped"].includes(r.conclusion ?? "")) passed = true;
        else return "failing";
      }
      if (!runs || runs.total_count <= page * 100) break;
    }
    return pending ? "pending" : passed ? "passing" : "none";
  }

  async function look(token: string | null, id: string, now: Date): Promise<Now | null> {
    const [owner, name, number] = id.split("/");
    const repo = `${owner}/${name}`;
    const p = (await ask(token, `/repos/${repo}/pulls/${number}`, now)) as { title: string; state: string; draft?: boolean; merged: boolean; user: { login: string } | null; head: { sha: string } } | null;
    if (!p) return null;
    const state = p.merged ? "merged" : p.state === "closed" ? "closed" : p.draft ? "draft" : "open";
    // Checks belong to where the pull request is to, even when it comes from a fork.
    return { title: String(p.title).slice(0, 300), author: p.user?.login ?? null, state, checks: isOver(state) || !/^[0-9a-f]{40,64}$/.test(p.head.sha) ? "none" : await checksOf(token, repo, p.head.sha, now) };
  }

  /** Links that make a pull request a task's own: in its description, or added by hand. */
  const own = (workspaceId: string) => and(eq(links.workspaceId, workspaceId), eq(links.fromKind, "task"), eq(links.toKind, "pull"));

  /** A task that has to be there for this person, held so that it can't go or change hands meanwhile. Returns who may hear of it. */
  async function hold(tx: Tx, s: Session, id: string): Promise<string[] | undefined> {
    const [t] = await tx.select().from(tasks).where(and(eq(tasks.id, id), visibleTasks(s))).for("share");
    if (!t) throw new TeamError("not_found", "That doesn't exist, or you can't see it.");
    return taskAudience(t);
  }

  /** Marks tasks done whose last open pull request was just merged. */
  async function complete(tx: Tx, workspaceId: string, id: string, now: Date): Promise<void> {
    const about = await tx.select({ id: links.fromId }).from(links).where(and(own(workspaceId), eq(links.toId, id)));
    for (const taskId of [...new Set(about.map((t) => t.id))].sort()) {
      // Held first, so two pull requests merged at once don't each wait for the other.
      const [t] = await tx.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId), isNull(tasks.finishedAt))).for("update");
      if (!t) continue;
      const left = await tx
        .select({ id: pulls.id })
        .from(links)
        .innerJoin(pulls, and(eq(pulls.workspaceId, links.workspaceId), eq(pulls.id, links.toId)))
        .where(and(own(workspaceId), eq(links.fromId, taskId), ne(pulls.id, id), sql`${pulls.state} NOT IN ('merged', 'closed')`))
        .limit(1);
      if (left.length) continue;
      const [updated] = await tx.update(tasks).set({ status: "done", finishedAt: now, updatedAt: now }).where(eq(tasks.id, taskId)).returning();
      await moveReminders(tx, updated!, now);
      await tx.insert(activity).values({ id: newId("act"), workspaceId, kind: "task", entityId: taskId, at: now, actorId: GITHUB, type: "status", detail: { from: t.status, to: "done" } });
      await core.emit(tx, { workspaceId }, "tasks", taskId, taskAudience(updated!));
      await addNextOccurrence(core, tx, { workspaceId, user: { id: GITHUB, name: "GitHub", email: "" } }, updated!, { today: now.toISOString().slice(0, 10), now, createdBy: updated!.createdBy });
    }
  }

  const nextIn = (n: Now | null, hasToken: boolean): number => {
    if (!n) return 60 * MINUTE;
    if (isOver(n.state)) return 24 * 60 * MINUTE;
    // GitHub answers 60 questions an hour without a token, and 5,000 with one. Each look takes about three.
    if (!hasToken) return 30 * MINUTE;
    return n.checks === "pending" ? MINUTE : 3 * MINUTE;
  };

  /** The next one due, held for a few minutes so no other worker takes it. */
  const claim = (now: Date) =>
    db.transaction(async (tx) => {
      const [r] = await tx
        .select({ p: pulls, g: github })
        .from(pulls)
        .innerJoin(github, and(eq(github.workspaceId, pulls.workspaceId), eq(github.enabled, true), or(isNull(github.heldUntil), lte(github.heldUntil, now))))
        .where(lte(pulls.nextAt, now))
        .orderBy(pulls.nextAt)
        .limit(1)
        .for("update", { of: pulls, skipLocked: true });
      if (r) await tx.update(pulls).set({ nextAt: new Date(now.getTime() + 5 * MINUTE) }).where(one(r.p));
      return r;
    });
  const one = (p: Pick<PullRow, "workspaceId" | "id">): SQL => and(eq(pulls.workspaceId, p.workspaceId), eq(pulls.id, p.id))!;

  const service = {
    async settings(session: Session | null): Promise<GitHubSettings> {
      const s = core.allow(session, "admin");
      const [g] = await db.select().from(github).where(eq(github.workspaceId, s.workspaceId));
      return { enabled: g?.enabled ?? false, hasToken: !!g?.secret, completeOnMerge: g?.completeOnMerge ?? false, lastError: g?.lastError ?? null };
    },

    /** Saves the settings. An empty token keeps the one there is. Turning it off forgets the token and what was read with it. */
    async saveSettings(session: Session | null, input: { enabled: boolean; token?: string | undefined; forgetToken?: boolean | undefined; completeOnMerge: boolean }): Promise<void> {
      const s = core.allow(session, "admin");
      const token = input.token?.trim();
      if (token && !/^[\w-]{20,400}$/.test(token)) throw new TeamError("invalid", "That doesn't look like a GitHub token.");
      await db.transaction(async (tx) => {
        const drop = !input.enabled || (input.forgetToken && !token);
        const set = { enabled: input.enabled, completeOnMerge: input.completeOnMerge, lastError: null, heldUntil: null, updatedAt: new Date(), ...(drop ? { secret: null } : token ? { secret: o.secrets.seal(token, context(s.workspaceId)) } : {}) };
        await tx.insert(github).values({ workspaceId: s.workspaceId, ...set }).onConflictDoUpdate({ target: github.workspaceId, set });
        const forget = drop ? { title: null, author: null, state: "unknown" as const, checks: "none" as const, checkedAt: null } : {};
        await tx.update(pulls).set({ ...forget, nextAt: new Date() }).where(eq(pulls.workspaceId, s.workspaceId));
        await core.emit(tx, s, "pulls");
      });
    },

    /** A task's pull requests: added by hand, or linked to in its description or the discussion about it. */
    async ofTask(session: Session | null, taskId: string): Promise<TaskPull[]> {
      const s = core.allow(session, "viewer");
      await core.mustSee(s, { kind: "task", id: taskId });
      const said = db.select({ id: comments.id }).from(comments).where(and(eq(comments.workspaceId, s.workspaceId), eq(comments.kind, "task"), eq(comments.entityId, taskId)));
      const rows = await db
        .select({ p: pulls, source: links.source })
        .from(links)
        .innerJoin(pulls, and(eq(pulls.workspaceId, links.workspaceId), eq(pulls.id, links.toId)))
        .where(and(eq(links.workspaceId, s.workspaceId), eq(links.toKind, "pull"), or(and(eq(links.fromKind, "task"), eq(links.fromId, taskId)), and(eq(links.fromKind, "comment"), inArray(links.fromId, said)))))
        .orderBy(links.createdAt);
      const out = new Map<string, TaskPull>();
      for (const r of rows) out.set(r.p.id, { id: r.p.id, ref: refOf(r.p), attached: r.source === "attached" || (out.get(r.p.id)?.attached ?? false) });
      return [...out.values()];
    },

    async attach(session: Session | null, taskId: string, address: string): Promise<void> {
      const s = core.allow(session, "editor");
      const id = readPull(address);
      if (!id) throw new TeamError("invalid", "Paste a pull request's address, like https://github.com/owner/repo/pull/12.");
      await db.transaction(async (tx) => {
        const audience = await hold(tx, s, taskId);
        await record(tx, s, [id]);
        await tx.insert(links).values({ workspaceId: s.workspaceId, fromKind: "task", fromId: taskId, toKind: "pull", toId: id, source: "attached" }).onConflictDoNothing();
        await core.emit(tx, s, "tasks", taskId, audience);
      });
    },

    async detach(session: Session | null, taskId: string, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const audience = await hold(tx, s, taskId);
        await tx.delete(links).where(and(own(s.workspaceId), eq(links.fromId, taskId), eq(links.toId, id), eq(links.source, "attached")));
        await core.emit(tx, s, "tasks", taskId, audience);
      });
    },

    /** Looks at the pull requests that are due. Returns how many. */
    async refresh(now = new Date(), most = 30): Promise<number> {
      let n = 0;
      for (; n < most; n++) {
        const due = await claim(now);
        if (!due) break;
        const { p, g } = due;
        const linked = await db.select({ x: sql`1` }).from(links).where(and(eq(links.workspaceId, p.workspaceId), eq(links.toKind, "pull"), eq(links.toId, p.id))).limit(1);
        if (!linked.length) {
          // Nothing points at it any more. Checked again as it's deleted: a link may just have been made.
          await db.delete(pulls).where(and(one(p), sql`NOT ${exists(db.select({ x: sql`1` }).from(links).where(and(eq(links.workspaceId, p.workspaceId), eq(links.toKind, "pull"), eq(links.toId, p.id))))}`));
          continue;
        }
        let found: Now | null;
        try {
          found = await look(g.secret && o.secrets.open(g.secret, context(p.workspaceId)), p.id, now);
        } catch (e) {
          if (e instanceof Held) {
            await db.update(github).set({ heldUntil: e.until, lastError: e.message }).where(and(eq(github.workspaceId, p.workspaceId), eq(github.updatedAt, g.updatedAt)));
            await db.update(pulls).set({ nextAt: e.until }).where(one(p));
          } else console.error(`GitHub: ${(e as Error).message}`);
          // Whatever was known stays, and it's tried again in a few minutes.
          continue;
        }
        await db.transaction(async (tx) => {
          // Settings changed while asking: that answer may be from a token that's been taken away.
          const [still] = await tx.select().from(github).where(eq(github.workspaceId, p.workspaceId)).for("share");
          const [was] = await tx.select().from(pulls).where(one(p)).for("update");
          if (!was || !still?.enabled || still.updatedAt.getTime() !== g.updatedAt.getTime()) return;
          const set = found ?? { title: null, author: null, state: "missing" as const, checks: "none" as const };
          await tx.update(pulls).set({ ...set, checkedAt: now, nextAt: new Date(now.getTime() + nextIn(found, !!g.secret)) }).where(one(p));
          if (still.lastError) await tx.update(github).set({ lastError: null, heldUntil: null }).where(eq(github.workspaceId, p.workspaceId));
          if (was.state !== set.state || was.checks !== set.checks || was.title !== set.title) await core.emit(tx, { workspaceId: p.workspaceId }, "pulls");
          // Only when it's seen to happen: linking something merged long ago finishes nothing.
          if (still.completeOnMerge && set.state === "merged" && (was.state === "open" || was.state === "draft")) await complete(tx, p.workspaceId, p.id, now);
        });
      }
      return n;
    },
  };
  return service;
}
