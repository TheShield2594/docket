import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { callServerFromEnv, type CallServer } from "../src/server";
import { setup, type Setup } from "./helpers";

const rooms = new Map<string, Set<string>>();
let down = false;
const muted: string[] = [];
const fake: CallServer = {
  url: "wss://calls.example.test",
  token: async (room, p) => `${room} ${p.id}`,
  async people(room) {
    if (down) throw new Error("down");
    return [...(rooms.get(room) ?? [])];
  },
  remove: async (room, id) => void rooms.get(room)?.delete(id),
  mute: async (room, id) => void muted.push(`${room} ${id}`),
};
const h = (await setup(undefined, undefined, undefined, fake, undefined, undefined, undefined, { baseUrl: "https://docket.example.test", secret: "n".repeat(32) })) as Setup;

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

  const told = async (s: typeof maria, id: string) => (await team.inbox.list(s)).filter((n) => n.type === "call" && n.entityId === id);

  it("only lets hosts admit, mute, remove, lock and hand over", async () => {
    const c = await team.chat.createChannel(maria, { name: "hosts" });
    await team.calls.join(james, c.id);
    await team.calls.join(lena, c.id);
    enter(c.id, james, lena);
    // An admin isn't a host for being one.
    for (const s of [maria, lena])
      for (const run of [() => team.calls.setRules(s, c.id, { locked: true }), () => team.calls.setRules(s, c.id, { lobby: true }), () => team.calls.admit(s, c.id, lena.user.id, true), () => team.calls.mute(s, c.id, james.user.id), () => team.calls.remove(s, c.id, james.user.id), () => team.calls.handTo(s, c.id, lena.user.id)])
        await expect(run()).rejects.toThrow("Only a host");
    expect(muted).toEqual([]);
    await team.calls.mute(james, c.id, lena.user.id);
    expect(muted).toEqual([`${c.id} ${lena.user.id}`]);
    await team.calls.handTo(james, c.id, lena.user.id);
    expect(await team.calls.view(lena, c.id)).toMatchObject({ isHost: true, hosts: [james.user.id, lena.user.id] });
    await expect(team.calls.remove(lena, c.id, james.user.id)).rejects.toThrow("to a host");
    await expect(team.calls.remove(james, c.id, lena.user.id)).rejects.toThrow("to a host");
  });

  it("keeps out whoever was removed, and everyone new once it's locked", async () => {
    const c = await team.chat.createChannel(maria, { name: "locked" });
    await team.calls.join(maria, c.id);
    await team.calls.join(james, c.id);
    enter(c.id, maria, james);
    await team.calls.remove(maria, c.id, james.user.id);
    expect([...rooms.get(c.id)!]).toEqual([maria.user.id]);
    await expect(team.calls.join(james, c.id)).rejects.toThrow("let you in");
    await team.calls.setRules(maria, c.id, { locked: true });
    await expect(team.calls.join(james, c.id)).rejects.toThrow("let you in");
    await expect(team.calls.join(lena, c.id)).rejects.toThrow("locked");
    // Whoever slips in with an old key is put out again.
    enter(c.id, maria, james);
    await team.calls.sweep();
    expect([...rooms.get(c.id)!]).toEqual([maria.user.id]);
    expect((await team.calls.view(maria, c.id))!.out).toEqual([{ id: james.user.id, name: james.user.name }]);
    await team.calls.admit(maria, c.id, james.user.id, true);
    expect(await team.calls.join(james, c.id)).toHaveProperty("token");
  });

  it("has people wait until a host lets them in, or doesn't", async () => {
    const c = await team.chat.createChannel(maria, { name: "lobby", isPrivate: true, memberIds: [james.user.id] });
    await team.calls.join(maria, c.id, { lobby: true });
    enter(c.id, maria);
    expect(await team.calls.join(james, c.id)).toEqual({ waiting: true });
    expect((await team.calls.view(maria, c.id))!.waiting.map((w) => w.id)).toEqual([james.user.id]);
    // Only hosts are told who's at the door.
    expect((await team.calls.view(james, c.id))!.waiting).toEqual([]);
    await team.calls.admit(maria, c.id, james.user.id, true);
    expect(await team.calls.join(james, c.id)).toHaveProperty("token");
    // The door, an invitation and being let in are all behind being able to see the channel.
    await expect(team.calls.join(lena, c.id)).rejects.toMatchObject(missing);
    await expect(team.calls.view(lena, c.id)).rejects.toMatchObject(missing);
    await expect(team.calls.invite(maria, c.id, [lena.user.id])).rejects.toThrow("Only people in");
    await expect(team.calls.admit(maria, c.id, lena.user.id, true)).rejects.toMatchObject(missing);
    await h.pool.query("insert into team_call_people (call_id, user_id, state) values ($1, $2, 'admitted')", [c.id, lena.user.id]);
    await expect(team.calls.join(lena, c.id)).rejects.toMatchObject(missing);
  });

  it("turns someone away until a host changes their mind", async () => {
    const c = await team.chat.createChannel(maria, { name: "door" });
    await team.calls.join(maria, c.id, { lobby: true });
    await team.calls.join(james, c.id);
    await team.calls.admit(maria, c.id, james.user.id, false);
    await expect(team.calls.join(james, c.id)).rejects.toThrow("let you in");
    await team.calls.join(lena, c.id);
    await team.calls.setRules(maria, c.id, { lobby: false });
    expect(await team.calls.join(lena, c.id)).toHaveProperty("token");
  });

  it("goes to whoever has been there longest when no host is", async () => {
    const c = await team.chat.createChannel(maria, { name: "handover" });
    for (const s of [maria, lena, james]) await team.calls.join(s, c.id);
    enter(c.id, james, lena);
    await team.calls.sweep();
    expect((await team.calls.view(lena, c.id))!.isHost).toBe(true);
    expect((await team.calls.view(james, c.id))!.isHost).toBe(false);
  });

  it("tells the members of a channel, and nobody else, until the call is over", async () => {
    const c = await team.chat.createChannel(maria, { name: "ringing", memberIds: [james.user.id] });
    await team.calls.join(maria, c.id);
    expect((await told(james, c.id)).map((n) => [n.actorName, n.about.href])).toEqual([[maria.user.name, `/call/${c.id}`]]);
    // Lena could open this public channel, but isn't in it.
    for (const s of [lena, maria, other]) expect(await told(s, c.id)).toEqual([]);
    expect((await team.chat.channels(lena)).find((x) => x.id === c.id)).toMatchObject({ calling: true });
    await team.calls.join(james, c.id);
    expect(await told(james, c.id)).toEqual([]);
    enter(c.id, maria);
    await team.calls.invite(maria, c.id, [james.user.id]);
    expect((await told(james, c.id)).map((n) => n.excerpt)).toEqual(["Asked you to join the call"]);
    await expect(team.calls.invite(maria, c.id, [lena.user.id])).rejects.toThrow("Only people in");
    await expect(team.calls.invite(lena, c.id, [james.user.id])).rejects.toThrow("Join the call first");
    rooms.clear();
    await h.pool.query("update team_calls set seen_at = now() - interval '2 minutes' where id = $1", [c.id]);
    await team.calls.sweep();
    expect(await told(james, c.id)).toEqual([]);
    expect((await team.chat.channels(lena)).find((x) => x.id === c.id)).toMatchObject({ calling: false });
  });

  it("tells the other person in a direct message once", async () => {
    const dm = await team.chat.openDm(maria, [lena.user.id]);
    const before = (await team.inbox.list(lena)).length;
    await team.calls.join(maria, dm.id);
    const now = await team.inbox.list(lena);
    expect(now.length - before).toBe(1);
    expect(now[0]).toMatchObject({ type: "call", actorName: maria.user.name });
  });

  it("puts a link to its call in an event when asked, and a copy gets its own", async () => {
    const base = "https://docket.example.test/call/";
    const at = { startsAt: new Date("2030-02-01T10:00:00Z"), endsAt: new Date("2030-02-01T11:00:00Z") };
    const make = (more: object) => team.events.create(maria, { title: "Review", ...at, ...more });
    expect((await make({})).location).toBe("");
    const a = await make({ callLink: true });
    expect(a.location).toBe(`${base}${a.id}`);
    const b = await make({ callLink: true, location: "Room 2", body: "Agenda" });
    expect([b.location, b.body]).toEqual(["Room 2", `Agenda\n\nJoin the call: ${base}${b.id}`]);
    const copy = await make({ callLink: true, location: a.location, body: b.body });
    expect([copy.location, copy.body]).toEqual([`${base}${copy.id}`, `Agenda\n\nJoin the call: ${base}${copy.id}`]);
    expect((await team.events.create(maria, { title: "Day", startsAt: new Date("2030-02-01T00:00:00Z"), endsAt: new Date("2030-02-02T00:00:00Z"), allDay: true, callLink: true })).location).toBe("");
    // The pages of people who say nothing about it stay as they were.
    expect((await team.events.settings(maria)).callLinks).toBe(false);
    await team.events.saveSettings(maria, { remind: 10, remindSynced: true, shareBusy: false, tz: "UTC", callLinks: true });
    await team.events.saveSettings(maria, { remind: 10, remindSynced: true, shareBusy: false, tz: "UTC" });
    expect((await team.events.settings(maria)).callLinks).toBe(true);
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
    expect(claims).toMatchObject({ sub: "usr_1", name: "Ada", video: { room: "chn_1", roomJoin: true, canPublishData: true } });
    // Hosts act through the platform, which checks who they are. No browser can do it by itself, or go by another name.
    expect(claims.video).not.toHaveProperty("roomAdmin");
    expect(claims.video).not.toHaveProperty("canUpdateOwnMetadata");
    expect(claims.exp - Date.now() / 1000).toBeLessThan(125);
  });
});
