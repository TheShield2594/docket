import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { DocSync, type SyncState } from "../lib/doc-sync";
import { embedFrom } from "../lib/embed";
import { sendLeftovers, type Unsent, type UnsentStore } from "../lib/unsent";

/** The server's end: it merges whatever arrives, unless it can't be reached. */
let server: Y.Doc;
let seq: number;
let mode: "up" | "down" | "refuse";
let kept: Map<string, Unsent>;
let syncs: DocSync[];

const store: UnsentStore = {
  put: async (e) => (kept.set(e.key, structuredClone(e)), true),
  of: async (user) => [...kept.values()].filter((e) => e.user === user),
  drop: async (key, stamp) => void ((stamp === undefined || kept.get(key)?.stamp === stamp) && kept.delete(key)),
};
const text = (d: Y.Doc) => d.getText("body").toString();
const settle = async (ms = 1000) => void (await vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  server = new Y.Doc();
  server.getText("body").insert(0, "middle");
  seq = 1;
  mode = "up";
  kept = new Map();
  syncs = [];
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (mode === "down") throw new TypeError("Failed to fetch");
    if (url.endsWith("?presence")) return new Response(null, { status: 204 });
    if (init?.method === "POST") {
      if (mode === "refuse") return new Response("Not yours.", { status: 404 });
      Y.applyUpdate(server, new Uint8Array(init.body as Uint8Array<ArrayBuffer>));
      return Response.json({ seq: ++seq });
    }
    return new Response(Y.encodeStateAsUpdate(server) as BodyInit, { headers: { "X-Doc-Seq": String(seq) } });
  });
});
afterEach(() => {
  for (const s of syncs) s.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(user: string | null = "usr_a", states: SyncState[] = []) {
  const s = new DocSync("notes", "nte_1", { seq, update: Buffer.from(Y.encodeStateAsUpdate(server)).toString("base64") }, (x) => states.push(x), user, store);
  s.start();
  syncs.push(s);
  return s;
}

describe("editing offline", () => {
  it("merges with what others did meanwhile, and forgets the copy kept here", async () => {
    const states: SyncState[] = [];
    const a = open("usr_a", states);
    await settle();
    mode = "down";
    a.doc.getText("body").insert(6, " end");
    await settle();
    expect(states.at(-1)).toBe("offline");
    expect(kept.size).toBe(1);
    expect(a.atRisk).toBe(false);
    server.getText("body").insert(0, "start ");
    seq++;
    mode = "up";
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(text(server)).toBe("start middle end");
    expect(text(a.doc)).toBe("start middle end");
    expect(states.at(-1)).toBe("saved");
    expect(kept.size).toBe(0);
  });

  it("picks up what was left when the page was closed offline", async () => {
    const a = open();
    await settle();
    mode = "down";
    a.doc.getText("body").insert(6, " one");
    a.doc.getText("body").insert(10, " two");
    await settle();
    a.stop();
    await settle();
    expect(text(server)).toBe("middle");
    server.getText("body").insert(0, "start ");
    seq++;
    mode = "up";
    const b = open();
    await settle();
    expect(text(b.doc)).toBe("start middle one two");
    expect(text(server)).toBe("start middle one two");
    expect(kept.size).toBe(0);
  });

  it("carries leftovers over if it's still offline, and nothing of anyone else's", async () => {
    const a = open();
    await settle();
    mode = "down";
    a.doc.getText("body").insert(0, "A ");
    await settle();
    a.stop();
    const other = open("usr_b");
    const reader = open(null);
    await settle();
    expect(text(other.doc)).toBe("middle");
    expect(text(reader.doc)).toBe("middle");
    const b = open();
    b.doc.getText("body").insert(0, "B ");
    await settle();
    expect(kept.size).toBe(1);
    mode = "up";
    await settle(60_000);
    expect(text(server)).toContain("A ");
    expect(text(server)).toContain("B ");
    expect(kept.size).toBe(0);
  });

  it("says when closing would lose something, because the browser can't keep it", async () => {
    const s = new DocSync("notes", "nte_1", { seq, update: null }, () => {}, "usr_a", { ...store, put: async () => false });
    s.start();
    syncs.push(s);
    mode = "down";
    s.doc.getText("body").insert(0, "x");
    await settle();
    expect(s.atRisk).toBe(true);
  });
});

describe("sendLeftovers", () => {
  const leave = (at: number) => {
    const d = new Y.Doc();
    d.getText("body").insert(0, "left ");
    kept.set("k", { key: "k", user: "usr_a", app: "notes", id: "nte_1", stamp: "1", at, data: Y.encodeStateAsUpdate(d) });
  };
  it("sends them without the page they're from being open", async () => {
    leave(0);
    mode = "down";
    await sendLeftovers("usr_a", store);
    expect(kept.size).toBe(1);
    mode = "up";
    await sendLeftovers("usr_b", store);
    expect(kept.size).toBe(1);
    await sendLeftovers("usr_a", store);
    expect(text(server)).toContain("left ");
    expect(kept.size).toBe(0);
  });
  it("gives up on what's still refused after two months, not while its note could still come back", async () => {
    mode = "refuse";
    leave(0);
    await sendLeftovers("usr_a", store, 59 * 86_400_000);
    expect(kept.size).toBe(1);
    await sendLeftovers("usr_a", store, 61 * 86_400_000);
    expect(kept.size).toBe(0);
  });
});

describe("embedFrom", () => {
  it("only takes addresses of databases here, and what says which rows", () => {
    const at = (s: string) => embedFrom(s, "https://x.test");
    expect(at("https://x.test/databases/dbs_1?layout=board&f=fld_1.is.a+b&page=3&evil=1")).toEqual({ id: "dbs_1", query: "layout=board&f=fld_1.is.a+b" });
    expect(at(" https://x.test/databases/dbs_1 ")).toEqual({ id: "dbs_1", query: "" });
    for (const no of ["https://y.test/databases/dbs_1", "https://x.test/databases/dbs_1/row_1", "https://x.test/notes/n", "see https://x.test/databases/dbs_1", "x"]) expect(at(no)).toBe(null);
  });
});
