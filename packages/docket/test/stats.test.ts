import { createDevAuth, devMembers } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import { asksNotToBeCounted, createFormService, createStats, findPublishedForm, tables } from "../src/server";
import { Visit, type VisitEvent } from "../src/ui/renderer/visit";
import { formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

/** A tab: what it remembers outlasts a page. */
function tab() {
  let kept: string | null = null;
  let clock = 0;
  const sent: VisitEvent[] = [];
  return { sent, wait: (s: number) => void (clock += s * 1000), load: () => new Visit((e) => void sent.push(...e), { get: () => kept, set: (v) => void (kept = v) }, () => 1_000 + clock) };
}

describe("a visit", () => {
  it("is counted once, with how far it got and how long it took", () => {
    const t = tab();
    let v = t.load();
    v.open("p1");
    v.leave();
    v.touched("name");
    v.answered();
    v.answered();
    v.page("p1");
    v.page("p2");
    v.page("p1");
    t.wait(65);
    expect(t.sent).toEqual([["view"], ["page", "p1"], ["start"], ["page", "p2"]]);
    // A reload leaves, and comes back.
    v.leave();
    v.leave();
    v = t.load();
    v.open("p1");
    expect(t.sent.splice(4)).toEqual([["leave", "name"], ["back", "name"]]);
    v.sent();
    expect(t.sent.splice(4)).toEqual([["submit", 65]]);
    // Another response from the same tab is another visit.
    t.load().open("p1");
    expect(t.sent.splice(4)).toEqual([["view"], ["page", "p1"]]);
  });

  it("goes on when it's resumed, and hasn't stopped if it was saved", () => {
    const t = tab();
    const v = t.load();
    v.open("p1");
    v.touched("name");
    v.answered();
    v.saved();
    v.leave();
    expect(t.sent).toEqual([["view"], ["page", "p1"], ["start"]]);
    const later = tab();
    const w = later.load();
    w.open("p2", ["p1", "p2"]);
    w.answered();
    w.page("p3");
    w.sent();
    expect(later.sent).toEqual([["page", "p3"], ["submit", null]]);
  });

  it("copes with what it can't read back", () => {
    const sent: VisitEvent[] = [];
    new Visit((e) => void sent.push(...e), { get: () => "{}", set: () => {} }).open("p1");
    expect(sent).toHaveLength(2);
  });
});

const h = (await testDb()) as TestDb;

describe.skipIf(!h)("counting", () => {
  afterAll(() => h.drop());
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const [editor, viewer] = ["usr_dev_james", "usr_dev_lena"].map((id) => auth.sessionFromCookie(auth.signIn(id))!);
  const formsSvc = createFormService({ db: h.db, auth });
  let clock = new Date("2026-03-01T12:00:00Z");
  const stats = createStats({ db: h.db, auth, now: () => clock });
  const page = (id: string, field: string) => ({ id, title: `The ${id}`, sections: [{ id: `s_${id}`, fields: [{ id: field, type: "text" as const, label: `Q ${field}` }] }] });

  let n = 0;
  async function publish(settings: object = {}, pages = [page("a", "one"), page("b", "two"), page("c", "three")]) {
    const { id } = await formsSvc.create(editor!, { title: "T", slug: `stats-${++n}` });
    const again = async (p: typeof pages) => {
      await formsSvc.saveDraft(editor!, id, { ...formInput([], { settings }), pages: p }, (await formsSvc.get(editor!, id)).draftUpdatedAt.toISOString());
      await formsSvc.publish(editor!, id, await formsSvc.previewPublish(editor!, id));
    };
    await again(pages);
    return { ...(await findPublishedForm(h.db, `stats-${n}`))!, again };
  }

  it("adds up a funnel, and where people stopped", async () => {
    const f = await publish();
    // One sends it, one leaves on the second page, one only looks.
    await stats.count(f.id, { version: 1, events: [["view"], ["page", "a"], ["start"], ["page", "b"], ["page", "c"], ["submit", 90]] });
    await stats.count(f.id, { version: 1, events: [["view"], ["page", "a"], ["start"], ["page", "b"]] });
    await stats.count(f.id, { version: 1, events: [["leave", "two"]] });
    await stats.count(f.id, { version: 1, events: [["view"], ["page", "a"]] });
    expect(await stats.insights(viewer!, f.id)).toMatchObject({
      views: 3,
      starts: 2,
      submits: 1,
      seconds: 90,
      pages: [{ id: "a", title: "The a", count: 3 }, { id: "b", count: 2 }, { id: "c", count: 1 }],
      leaves: [{ id: "two", label: "Q two", page: "The b", count: 1 }],
    });
    await stats.count(f.id, { version: 1, events: [["back", "two"]] });
    expect((await stats.insights(viewer!, f.id)).leaves).toEqual([]);
  });

  it("can be narrowed to a version or some days, and keeps pages there were before", async () => {
    const f = await publish();
    clock = new Date("2026-03-01T12:00:00Z");
    await stats.count(f.id, { version: 1, events: [["view"], ["page", "c"]] });
    await f.again([page("a", "one"), page("b", "two")]);
    clock = new Date("2026-03-05T12:00:00Z");
    await stats.count(f.id, { version: 2, events: [["view"], ["submit", 999_999]] });
    expect(await stats.insights(viewer!, f.id)).toMatchObject({ views: 2, seconds: null, versions: [2, 1], pages: [{ id: "a" }, { id: "b" }, { id: "c", count: 1 }] });
    expect(await stats.insights(viewer!, f.id, { version: 2 })).toMatchObject({ views: 1, submits: 1, pages: [{ id: "a" }, { id: "b" }] });
    expect(await stats.insights(viewer!, f.id, { from: "2026-03-01", to: "2026-03-01" })).toMatchObject({ views: 1, submits: 0 });
    expect(await stats.insights(viewer!, f.id, { from: "2026-03-06" })).toMatchObject({ views: 0 });
  });

  it("counts many at once", async () => {
    const f = await publish();
    await Promise.all(Array.from({ length: 20 }, (_, i) => stats.count(f.id, { version: 1, events: i % 2 ? [["view"], ["page", "a"], ["start"]] : [["start"], ["page", "a"], ["view"]] })));
    expect(await stats.insights(viewer!, f.id)).toMatchObject({ views: 20, starts: 20 });
  });

  it("keeps nothing but counts, and nothing it doesn't know", async () => {
    await h.db.delete(tables.formStats);
    const f = await publish();
    for (const bad of [null, {}, { version: 1, events: [["view"]], ip: "1.2.3.4" }, { version: 1, events: [["view", "my answer"]] }, { version: 9, events: [["view"]] }, { version: 1, events: [["page", "Ada Lovelace"], ["leave", "ada@example.com"]] }, { version: 1, events: Array(21).fill(["view"]) }]) await stats.count(f.id, bad);
    expect(await h.db.select().from(tables.formStats)).toEqual([]);
    await stats.count(f.id, { version: 1, events: [["leave", "one"]] });
    expect(await h.db.select().from(tables.formStats)).toEqual([{ formId: f.id, version: 1, day: "2026-03-05", metric: "leave", key: "one", count: 1 }]);
    const off = await publish({ analytics: { enabled: false } });
    await stats.count(off.id, { version: 1, events: [["view"]] });
    expect(await h.db.select().from(tables.formStats)).toHaveLength(1);
  });

  it("leaves out browsers that ask it to, and other workspaces", async () => {
    expect([{ "sec-gpc": "1" }, { DNT: "1" }, { DNT: "0" }, {}].map((h) => asksNotToBeCounted(new Headers(h as HeadersInit)))).toEqual([true, true, false, false]);
    const f = await publish();
    await expect(stats.insights({ ...viewer!, workspaceId: "wsp_x" }, f.id)).rejects.toThrow();
    await expect(stats.insights(viewer!, "frm_no")).rejects.toMatchObject({ code: "not_found" });
  });
});
