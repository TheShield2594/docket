import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { callServerFromEnv, type CallServer } from "../src/server";
import { setup, type Setup } from "./helpers";

const rooms = new Map<string, Set<string>>();
let down = false;
const fake: CallServer = {
  url: "wss://calls.example.test",
  token: async (room, p) => `${room} ${p.id}`,
  async people(room) {
    if (down) throw new Error("down");
    return [...(rooms.get(room) ?? [])];
  },
  remove: async (room, id) => void rooms.get(room)?.delete(id),
};
const h = (await setup(undefined, undefined, undefined, fake)) as Setup;

describe.skipIf(!h)("calls", () => {
  afterAll(() => h?.drop());
  beforeEach(() => {
    rooms.clear();
    down = false;
  });
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const missing = { code: "not_found" };
  const enter = (id: string, ...people: (typeof maria)[]) => rooms.set(id, new Set(people.map((p) => p.user.id)));

  it("lets in only the people in a private channel or direct message", async () => {
    const c = await team.chat.createChannel(maria, { name: "board", isPrivate: true, memberIds: [james.user.id] });
    const dm = await team.chat.openDm(maria, [james.user.id]);
    for (const id of [c.id, dm.id]) {
      expect(await team.calls.join(james, id)).toEqual({ url: fake.url, token: `${id} ${james.user.id}` });
      enter(id, james);
      expect((await team.calls.get(maria, id)).people).toEqual(["James Reyes"]);
      for (const s of [lena, other]) {
        await expect(team.calls.join(s, id)).rejects.toMatchObject(missing);
        await expect(team.calls.get(s, id)).rejects.toMatchObject(missing);
        expect(await team.calls.underWay(s, id)).toBe(false);
        expect((await team.resolve(s, [{ kind: "call", id }])).size).toBe(0);
      }
    }
    await expect(team.calls.join(null, c.id)).rejects.toThrow();
    await expect(team.calls.join(maria, "tsk_nope")).rejects.toMatchObject(missing);
  });

  it("says once in the channel that a call has started", async () => {
    const c = await team.chat.createChannel(maria, { name: "daily" });
    await Promise.all([maria, james, lena].map((s) => team.calls.join(s, c.id)));
    const { messages } = await team.chat.messages(maria, c.id);
    expect(messages.map((m) => m.body)).toEqual([`Started a call: @[Join](call:${c.id})`]);
    expect(await team.calls.underWay(lena, c.id)).toBe(true);
    expect([...(await team.resolve(lena, [{ kind: "call", id: c.id }])).values()]).toMatchObject([{ title: "Call in #daily", href: `/call/${c.id}` }]);
  });

  it("puts someone out when they leave the channel, or stop belonging to it", async () => {
    const c = await team.chat.createChannel(maria, { name: "secret", isPrivate: true, memberIds: [james.user.id, lena.user.id] });
    await team.calls.join(maria, c.id);
    enter(c.id, maria, james, lena);
    await team.chat.leave(james, c.id);
    expect([...rooms.get(c.id)!]).toEqual([maria.user.id, lena.user.id]);
    await h.pool.query("delete from team_channel_members where channel_id = $1 and user_id = $2", [c.id, lena.user.id]);
    await team.calls.sweep();
    expect([...rooms.get(c.id)!]).toEqual([maria.user.id]);
  });

  it("ends a call that's been empty for a while, and then another can start", async () => {
    const c = await team.chat.createChannel(maria, { name: "short" });
    await team.calls.join(maria, c.id);
    await team.calls.sweep();
    expect(await team.calls.underWay(maria, c.id)).toBe(true);
    const age = () => h.pool.query("update team_calls set seen_at = now() - interval '2 minutes' where id = $1", [c.id]);
    await age();
    enter(c.id, maria);
    await team.calls.sweep();
    rooms.clear();
    await team.calls.sweep();
    expect(await team.calls.underWay(maria, c.id)).toBe(true);
    await age();
    await team.calls.sweep();
    expect(await team.calls.underWay(maria, c.id)).toBe(false);
    await team.calls.join(james, c.id);
    await age();
    await team.calls.join(james, c.id);
    expect((await team.chat.messages(maria, c.id)).messages).toHaveLength(3);
  });

  it("holds a call in an event, which stays its owner's if it's private", async () => {
    const at = { startsAt: new Date("2030-01-01T10:00:00Z"), endsAt: new Date("2030-01-01T11:00:00Z") };
    const { rows } = await h.pool.query("insert into team_events (id, uid, workspace_id, title, starts_at, ends_at, tz, owner_id, created_by) values ('evt_open', 'u1', $1, 'Review', $2, $3, 'UTC', null, $4), ('evt_mine', 'u2', $1, 'Mine', $2, $3, 'UTC', $4, $4) returning id", [maria.workspaceId, at.startsAt, at.endsAt, maria.user.id]);
    expect(rows).toHaveLength(2);
    await team.calls.join(james, "evt_open");
    expect(await team.calls.underWay(lena, "evt_open")).toBe(true);
    await team.calls.join(maria, "evt_mine");
    await expect(team.calls.join(james, "evt_mine")).rejects.toMatchObject(missing);
  });

  it("says so when the call server is down, and starts nothing", async () => {
    const c = await team.chat.createChannel(maria, { name: "quiet" });
    down = true;
    await expect(team.calls.join(maria, c.id)).rejects.toThrow("didn't answer");
    expect(await team.calls.underWay(maria, c.id)).toBe(false);
    expect((await team.chat.messages(maria, c.id)).messages).toEqual([]);
    await expect(team.calls.sweep()).resolves.toBeUndefined();
  });
});

describe("the call server's settings", () => {
  const env = { LIVEKIT_URL: "http://127.0.0.1:7880", LIVEKIT_API_KEY: "key", LIVEKIT_API_SECRET: "s".repeat(32) };
  it("are all there, or calls aren't offered", () => {
    expect(callServerFromEnv({})).toBeUndefined();
    expect(() => callServerFromEnv({ LIVEKIT_URL: "x" })).toThrow("LIVEKIT_API_KEY");
    expect(callServerFromEnv(env)!.url).toBe("ws://127.0.0.1:7880");
    expect(callServerFromEnv({ ...env, LIVEKIT_PUBLIC_URL: "wss://calls.example.test" })!.url).toBe("wss://calls.example.test");
  });
  it("make a key to one room, for one person, that soon runs out", async () => {
    const jwt = await callServerFromEnv(env)!.token("chn_1", { id: "usr_1", name: "Ada" });
    const claims = JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString()) as { sub: string; exp: number; video: Record<string, unknown> };
    expect(claims).toMatchObject({ sub: "usr_1", name: "Ada", video: { room: "chn_1", roomJoin: true, canPublishData: false } });
    expect(claims.video).not.toHaveProperty("roomAdmin");
    expect(claims.exp - Date.now() / 1000).toBeLessThan(125);
  });
});
