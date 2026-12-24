import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { findPulls, pullHref, pullName, readPull } from "../src/pulls";
import { tables } from "../src/server";
import { setup, type Setup } from "./helpers";

describe("addresses", () => {
  it("are found in text, whichever page of the pull request they're to", () => {
    expect(readPull("https://github.com/Acme/Site.js/pull/12")).toBe("acme/site.js/12");
    expect(readPull("https://github.com/acme/site/pull/12/files?w=1#diff")).toBe("acme/site/12");
    for (const no of ["https://github.com/acme/site/issues/12", "https://github.com/acme/../pull/1", "https://evil.test/https://github.com/a/b/pull/1", "https://github.com.evil.test/a/b/pull/1", "http://github.com/a/b/pull/1", "https://github.com/a/b/pull/0", "https://github.com/a/b/pull/12x"]) expect(readPull(no), no).toBe(null);
    expect(findPulls("See https://github.com/a/b/pull/1, (https://github.com/A/B/pull/1) and [this](https://github.com/a/c/pull/22).")).toEqual(["a/b/1", "a/c/22"]);
    expect([pullName("a/b/1"), pullHref("a/b/1")]).toEqual(["a/b#1", "https://github.com/a/b/pull/1"]);
  });
});

type PR = { state?: string; merged?: boolean; draft?: boolean; title?: string; runs?: [string, string | null][]; status?: string; reply?: () => Response };
const prs: Record<string, PR> = {};
const asked: { url: string; auth: string | null }[] = [];
const github = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  asked.push({ url: url.pathname, auth: new Headers(init?.headers).get("authorization") });
  const [, , owner, repo, , rest, last] = url.pathname.split("/");
  if (url.pathname.includes("/pulls/")) {
    const p = prs[`${owner}/${repo}/${rest}`];
    if (p?.reply) return p.reply();
    return p ? Response.json({ title: p.title ?? "Fix it", state: p.state ?? "open", merged: p.merged ?? false, draft: p.draft ?? false, user: { login: "ada" }, head: { sha: rest!.padStart(40, "0") } }) : new Response("", { status: 404 });
  }
  const p = prs[`${owner}/${repo}/${Number(rest)}`]!;
  if (last === "status") return Response.json({ state: p.status ?? "pending", total_count: p.status ? 1 : 0 });
  return Response.json({ total_count: p.runs?.length ?? 0, check_runs: (p.runs ?? []).map(([status, conclusion]) => ({ status, conclusion })) });
});

const h = (await setup(undefined, undefined, undefined, undefined, undefined, undefined, github as typeof fetch)) as Setup;
describe.skipIf(!h)("pull requests", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const url = (id: string) => pullHref(id);
  const ref = async (id: string, who = maria) => (await team.resolve(who, [{ kind: "pull", id }])).get(`pull:${id}`);
  /** Long enough from now that everything is due. */
  let clock = Date.now();
  const later = () => new Date((clock += 26 * 3_600_000));
  const on = (x: object = {}) => team.github.saveSettings(maria, { enabled: true, completeOnMerge: true, token: "ghp_" + "a".repeat(36), ...x });
  beforeEach(() => void (asked.length = 0));

  it("aren't asked about until an admin turns it on", async () => {
    prs["a/b/1"] = { title: "Add doors", runs: [["completed", "success"], ["in_progress", null]] };
    const t = await team.tasks.create(james, { title: "Doors", body: `In ${url("a/b/1")}` });
    expect(await team.github.refresh(later())).toBe(0);
    expect(asked).toEqual([]);
    expect(await team.github.ofTask(lena, t.id)).toMatchObject([{ id: "a/b/1", attached: false, ref: { title: "a/b#1", detail: "Not checked yet", href: "https://github.com/a/b/pull/1" } }]);
    await expect(team.github.settings(james)).rejects.toThrow();
    await expect(team.github.saveSettings(james, { enabled: true, completeOnMerge: false })).rejects.toThrow();
    await on();
    expect(JSON.stringify(await team.github.settings(maria))).not.toContain("ghp_");
    expect(JSON.stringify(await h.db.select().from(tables.github))).not.toContain("ghp_");
    await team.github.refresh(later());
    expect(asked[0]!.auth).toBe("Bearer ghp_" + "a".repeat(36));
    expect(await ref("a/b/1")).toMatchObject({ title: "a/b#1 Add doors", detail: "Open, checks running", pull: { state: "open", checks: "pending" } });
    expect(await ref("a/b/1", other)).toBeUndefined();
  });

  it("show their checks", async () => {
    const c = await team.chat.createChannel(maria, { name: "dev" });
    await team.chat.post(lena, c.id, [2, 3, 4, 5, 6, 7].map((n) => url(`a/b/${n}`)).join("\n"));
    Object.assign(prs, {
      "a/b/2": { runs: [["completed", "success"], ["completed", "skipped"]] },
      "a/b/3": { runs: [["completed", "success"], ["completed", "failure"]] },
      "a/b/4": { status: "success" },
      "a/b/5": { status: "failure", runs: [["completed", "success"]] },
      "a/b/6": { draft: true },
    });
    await team.github.refresh(later());
    const got = [];
    for (const n of [2, 3, 4, 5, 6, 7]) got.push((await ref(`a/b/${n}`))!.detail);
    expect(got).toEqual(["Open, checks passed", "Open, checks failed", "Open, checks passed", "Open, checks failed", "Draft", "Can't be read"]);
  });

  it("finish a task when the last of its own is merged, if that's wanted", async () => {
    Object.assign(prs, { "a/c/1": {}, "a/c/2": {}, "a/c/3": { state: "closed", merged: true }, "a/c/4": {} });
    const t = await team.tasks.create(james, { title: "Two parts", body: url("a/c/1") });
    await team.github.attach(james, t.id, `${url("a/c/2")}/files`);
    const old = await team.tasks.create(james, { title: "After", body: url("a/c/3") });
    const talk = await team.tasks.create(james, { title: "Only mentioned" });
    await team.tasks.comment(james, talk.id, `Like ${url("a/c/1")}`);
    expect(await team.github.ofTask(james, talk.id)).toMatchObject([{ id: "a/c/1", attached: false }]);
    await team.github.refresh(later());
    const status = async (id: string) => (await team.tasks.get(maria, id)).task.status;
    prs["a/c/1"] = { state: "closed", merged: true };
    await team.github.refresh(later());
    expect((await ref("a/c/1"))!.detail).toBe("Merged");
    expect(await status(t.id)).toBe("todo");
    prs["a/c/2"] = { state: "closed", merged: true };
    await team.github.refresh(later());
    expect([await status(t.id), await status(old.id), await status(talk.id)]).toEqual(["done", "todo", "todo"]);
    expect((await team.tasks.get(maria, t.id)).history.at(-1)).toMatchObject({ name: "GitHub", row: { type: "status", detail: { from: "todo", to: "done" } } });

    await on({ token: "", completeOnMerge: false });
    const off = await team.tasks.create(james, { title: "By hand", body: url("a/c/4") });
    await team.github.refresh(later());
    prs["a/c/4"] = { state: "closed", merged: true };
    await team.github.refresh(later());
    expect((await ref("a/c/4"))!.detail).toBe("Merged");
    expect(await status(off.id)).toBe("todo");
  });

  it("can be added and taken off by hand", async () => {
    const t = await team.tasks.create(james, { title: "T" });
    await expect(team.github.attach(james, t.id, "https://example.test/pull/1")).rejects.toThrow("Paste a pull request");
    await expect(team.github.attach(lena, t.id, url("a/b/1"))).rejects.toThrow();
    await expect(team.github.attach(other, t.id, url("a/b/1"))).rejects.toMatchObject({ code: "not_found" });
    await team.github.attach(james, t.id, url("a/b/1"));
    expect(await team.github.ofTask(james, t.id)).toMatchObject([{ attached: true }]);
    await team.github.detach(james, t.id, "a/b/1");
    expect(await team.github.ofTask(james, t.id)).toEqual([]);
  });

  it("wait when GitHub says to, and forget what nothing links to", async () => {
    await on();
    const t = await team.tasks.create(james, { title: "Busy", body: url("z/z/1") });
    const now = later();
    prs["z/z/1"] = { reply: () => new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(now.getTime() / 1000) + 1800) } }) };
    await h.db.update(tables.pulls).set({ nextAt: new Date(now.getTime() + 3_600_000) });
    await h.db.update(tables.pulls).set({ nextAt: now }).where(eq(tables.pulls.id, "z/z/1"));
    await team.github.refresh(now);
    expect((await team.github.settings(maria)).lastError).toContain("limiting");
    expect(await team.github.refresh(new Date(now.getTime() + 60_000))).toBe(0);
    prs["z/z/1"] = {};
    await team.github.refresh(new Date(now.getTime() + 1_900_000));
    expect((await ref("z/z/1"))!.detail).toBe("Open");
    expect((await team.github.settings(maria)).lastError).toBe(null);
    await team.tasks.update(james, t.id, { body: "Never mind" });
    await team.github.refresh(later());
    expect(await ref("z/z/1")).toBeUndefined();
    prs["a/b/1"] = { reply: () => new Response("", { status: 401 }) };
    await team.github.refresh(later());
    expect((await team.github.settings(maria)).lastError).toContain("doesn't accept the token");
  });

  it("are forgotten when it's turned off", async () => {
    await team.github.saveSettings(maria, { enabled: false, completeOnMerge: false });
    expect(await team.github.settings(maria)).toEqual({ enabled: false, hasToken: false, completeOnMerge: false, lastError: null });
    expect(await h.db.select().from(tables.pulls).where(and(eq(tables.pulls.workspaceId, maria.workspaceId), eq(tables.pulls.state, "unknown")))).toHaveLength((await h.db.select().from(tables.pulls)).length);
    await team.github.refresh(later());
    expect(asked).toEqual([]);
  });
});
