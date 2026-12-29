import { createECDH, randomBytes } from "node:crypto";
import { MailError, type Message } from "@platform/mail";
import * as ece from "http_ece";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asTime, digestDay, dueToday, kindOf, NOTICE_KINDS, NOTIFICATION_TYPES, quietEnds, quietStarts, readTime, waiting } from "../src/notices";
import { newPushKeys, pushFromEnv } from "../src/server";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

describe("when someone wants to hear about things", () => {
  const at = (s: string) => new Date(s);
  it("puts every notification under one kind", () => {
    expect(Object.values(NOTICE_KINDS).flat().sort()).toEqual([...NOTIFICATION_TYPES].sort());
    expect(kindOf("reply")).toBe("replies");
  });
  it("knows quiet hours past midnight and on someone's own clock", () => {
    const q = { tz: "Europe/London", quietFrom: 22 * 60, quietTo: 7 * 60 };
    expect(quietEnds(q, at("2026-01-10T22:00:00Z"))).toEqual(at("2026-01-11T07:00:00Z"));
    expect(quietEnds(q, at("2026-01-10T06:59:30Z"))).toEqual(at("2026-01-10T07:00:00Z"));
    expect(quietEnds(q, at("2026-01-10T07:00:00Z"))).toBeNull();
    expect(quietEnds(q, at("2026-07-10T21:30:00Z"))).toEqual(at("2026-07-11T06:00:00Z"));
    expect(quietStarts(q, at("2026-01-10T21:00:00Z"))).toEqual(at("2026-01-10T22:00:00Z"));
    expect(quietEnds({ ...q, quietFrom: null, quietTo: null }, at("2026-01-10T23:00:00Z"))).toBeNull();
  });
  it("keeps to the clock when it changes in the night", () => {
    const q = { tz: "Europe/London", quietFrom: 22 * 60, quietTo: 7 * 60 };
    expect(quietEnds(q, at("2026-03-28T23:00:00Z"))).toEqual(at("2026-03-29T06:00:00Z"));
    expect(quietEnds(q, at("2026-10-24T22:00:00Z"))).toEqual(at("2026-10-25T07:00:00Z"));
    expect(quietStarts({ ...q, quietFrom: 3 * 60 }, at("2026-03-29T00:30:00Z"))).toEqual(at("2026-03-29T02:00:00Z"));
  });
  it("knows which day's email is due", () => {
    expect(digestDay(at("2026-03-01T07:59:00Z"), "UTC", 8)).toBe("2026-02-28");
    expect(digestDay(at("2026-03-01T08:00:00Z"), "UTC", 8)).toBe("2026-03-01");
    expect(digestDay(at("2026-03-01T23:30:00Z"), "Asia/Tokyo", 8)).toBe("2026-03-02");
  });
  it("reads and writes times", () => {
    expect([readTime("07:05"), readTime("24:00"), readTime("")]).toEqual([425, null, null]);
    expect(asTime(425)).toBe("07:05");
    expect([waiting(1), waiting(3)]).toEqual(["1 thing is waiting for you", "3 things are waiting for you"]);
  });
  it("says what's due today without dwelling on it", () => {
    expect(dueToday(["Call Sam"], true)).toBe("Due today: Call Sam");
    expect(dueToday(["Call Sam", "Post", "Bins"], true)).toBe("3 things are due today: Call Sam, and 2 more");
    expect([dueToday(["Call Sam"], false), dueToday(["Call Sam", "Post"], false)]).toEqual(["Something of yours is due today.", "2 things of yours are due today."]);
  });
  it("makes keys of its own on https, the same ones each time", () => {
    const env = { APP_URL: "https://team.us.test/", MAIL_SECRET: "m".repeat(32) };
    const keys = pushFromEnv(env)!;
    expect(keys).toEqual(pushFromEnv(env));
    expect(keys.contact).toBe("https://team.us.test");
    const pair = createECDH("prime256v1");
    pair.setPrivateKey(Buffer.from(keys.privateKey, "base64url"));
    expect(pair.getPublicKey().toString("base64url")).toBe(keys.publicKey);
    expect(pushFromEnv({ ...env, MAIL_SECRET: "x".repeat(32) })!.publicKey).not.toBe(keys.publicKey);
    expect(pushFromEnv({ ...env, PUSH_CONTACT: "mailto:a@us.test" })!.contact).toBe("mailto:a@us.test");
    expect(() => pushFromEnv({ ...env, PUSH_CONTACT: "a@us.test" })).toThrow("PUSH_CONTACT");
    expect([pushFromEnv({ ...env, APP_URL: "http://localhost:3000" }), pushFromEnv({ APP_URL: env.APP_URL })]).toEqual([null, null]);
  });
  it("wants both keys and someone to write to, or nothing", async () => {
    const k = await newPushKeys();
    const env = { PUSH_PUBLIC_KEY: k.publicKey, PUSH_PRIVATE_KEY: k.privateKey, PUSH_CONTACT: "mailto:a@us.test" };
    expect(pushFromEnv({})).toBeNull();
    expect(pushFromEnv(env)).toEqual({ ...k, contact: "mailto:a@us.test" });
    for (const wrong of [{ PUSH_PRIVATE_KEY: "" }, { PUSH_CONTACT: "a@us.test" }, { PUSH_PUBLIC_KEY: "abc" }]) expect(() => pushFromEnv({ ...env, ...wrong })).toThrow("PUSH_");
  });
});

/** A browser: what it gives the server, and how it reads what comes. */
function browser(name: string) {
  const ecdh = createECDH("prime256v1");
  const auth = randomBytes(16).toString("base64url");
  const p256dh = ecdh.generateKeys().toString("base64url");
  return { input: { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh, auth, label: name, tz: "UTC" }, read: (b: Uint8Array) => JSON.parse(ece.decrypt(Buffer.from(b), { version: "aes128gcm", privateKey: ecdh, authSecret: auth }).toString()) as { body: string; url: string; tag: string } };
}
type Sent = { to: string; body: Uint8Array; headers: Record<string, string>; redirect: string | undefined };
const pushed: Sent[] = [];
const answers = new Map<string, number | "away">();
const mails: Message[] = [];
let mailFails: MailError | null = null;
let time = new Date();
const h = (await setup(undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
  push: { ...(await newPushKeys()), contact: "mailto:admin@us.test" },
  baseUrl: "https://team.us.test/",
  secret: "n".repeat(32),
  now: () => time,
  fetch: (async (url: string, init: RequestInit) => {
    const answer = answers.get(url.split("/").at(-1)!) ?? 201;
    if (answer === "away") throw new TypeError("fetch failed");
    pushed.push({ to: url.split("/").at(-1)!, body: init.body as Uint8Array, headers: init.headers as Record<string, string>, redirect: init.redirect });
    return new Response(null, { status: answer });
  }) as typeof fetch,
  mail: { send: async (m: Message) => { if (mailFails) throw mailFails; mails.push(m); } },
} as never)) as Setup;

describe.skipIf(!h)("notifications outside the app", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const off = { kinds: ["mentions", "assigned", "replies", "direct", "events"] as never, details: false, quietFrom: null, quietTo: null, digest: false, digestHour: 8, dueHour: null, tz: "UTC" };
  const at = (who: typeof maria) => mentionToken({ label: who.user.name, kind: "user", id: who.user.id });
  const task = (title: string, body = at(james), s = maria) => team.tasks.create(s, { title, body });
  /** Later, past the moment a push waits for someone to see it in the app. */
  const later = (ms = 60_000) => { time = new Date(time.getTime() + ms); };
  const laptop = browser("laptop");
  const phone = browser("phone");
  const drain = async () => { later(); return team.notices.push(); };
  /** Rows carry the real time, so what's new is moved to this clock's. */
  const settle = () => h.pool.query("update team_notifications set created_at = $1::timestamptz + interval '1 second', push_at = push_at - created_at + $1::timestamptz where read_at is null and created_at < $1::timestamptz - interval '1 year'", [time]);
  const morning = (day: number, hour = 8) => { time = new Date(Date.UTC(2031, 0, day, hour, 1)); };

  beforeEach(async () => {
    pushed.length = mails.length = 0;
    answers.clear();
    mailFails = null;
    time = new Date();
    await h.pool.query("update team_notifications set push_at = null, read_at = coalesce(read_at, now())");
    await h.pool.query("delete from team_mutes");
  });

  it("sends nothing to anyone who hasn't turned it on", async () => {
    await task("Quiet");
    expect(await drain()).toBe(0);
    expect(await team.notices.sendDigests()).toBe(0);
    expect([pushed, mails]).toEqual([[], []]);
    expect(await team.notices.muted(james, { kind: "task", id: "x" })).toBeNull();
    expect((await team.notices.settings(james, "Europe/Paris")).settings).toMatchObject({ digest: false, details: false, tz: "Europe/Paris" });
  });

  it("tells someone once a day what's due, at their hour, and tries a browser when asked", async () => {
    const own = browser("own");
    const id = await team.notices.addDevice(lena, own.input);
    expect((await team.notices.settings(lena)).settings.dueHour).toBe(9);
    await team.notices.save(lena, { ...off, details: true, dueHour: 9 });
    const due = (title: string, more: object = {}) => team.tasks.create(maria, { title, assigneeId: lena.user.id, dueOn: "2031-01-05", ...more });
    await due("Water the plants");
    await due("Pay the rent", { priority: 3 });
    await due("Done", { status: "done" });
    await due("Late", { dueOn: "2031-01-04" });
    await team.tasks.create(maria, { title: "Maria's secret", dueOn: "2031-01-05", isPrivate: true });
    await h.pool.query("update team_notifications set push_at = null, read_at = now()");
    morning(5, 8);
    expect(await team.notices.pushDue()).toBe(0);
    morning(5, 9);
    answers.set("own", "away");
    expect(await team.notices.pushDue()).toBe(0);
    answers.clear();
    expect((await Promise.all([team.notices.pushDue(), team.notices.pushDue()])).reduce((a, b) => a + b)).toBe(1);
    expect(await team.notices.pushDue()).toBe(0);
    expect(own.read(pushed.at(-1)!.body)).toEqual({ body: "2 things are due today: Pay the rent, and 1 more", url: "/today", tag: "due-today" });
    // Only the browser that missed it hears again, by what's chosen by now.
    const spare = browser("spare");
    await team.notices.addDevice(lena, spare.input);
    morning(6, 9);
    await due("Sixth", { dueOn: "2031-01-06" });
    const muted = await due("Not this", { dueOn: "2031-01-06", priority: 3 });
    await team.notices.mute(lena, { kind: "task", id: muted.id }, true);
    answers.set("spare", "away");
    expect(await team.notices.pushDue()).toBe(1);
    expect(own.read(pushed.at(-1)!.body).body).toBe("Due today: Sixth");
    answers.clear();
    await team.notices.save(lena, { ...off, details: false, dueHour: 9 });
    expect(await team.notices.pushDue()).toBe(1);
    expect([pushed.at(-1)!.to, spare.read(pushed.at(-1)!.body).body]).toEqual(["spare", "Something of yours is due today."]);
    expect(await team.notices.pushDue()).toBe(0);
    await h.pool.query("delete from team_push_devices where label = 'spare'");
    // Nothing's due, and a server that was off all morning doesn't bring it up in the evening.
    morning(8, 9);
    expect(await team.notices.pushDue()).toBe(0);
    await due("Tomorrow's", { dueOn: "2031-01-09" });
    morning(9, 20);
    expect(await team.notices.pushDue()).toBe(0);
    await expect(team.notices.save(lena, { ...off, dueHour: 24 })).rejects.toMatchObject({ code: "invalid" });

    await team.notices.tryDevice(lena, id);
    expect(own.read(pushed.at(-1)!.body).body).toBe("Notifications work here.");
    await expect(team.notices.tryDevice(james, id)).rejects.toMatchObject({ code: "not_found" });
    answers.set("own", 410);
    await expect(team.notices.tryDevice(lena, id)).rejects.toMatchObject({ code: "invalid" });
    expect((await team.notices.settings(lena)).devices).toEqual([]);
    await h.pool.query("delete from team_notice_settings");
  });

  it("pushes a mention to whoever turned it on, and nobody else, saying only what kind of thing it is", async () => {
    await team.notices.addDevice(james, laptop.input);
    const t = await task("Sack the caretaker", `${at(james)} ${at(lena)}`);
    expect(await team.notices.push()).toBe(0);
    expect(await drain()).toBe(1);
    expect(pushed.map((p) => p.to)).toEqual(["laptop"]);
    expect(laptop.read(pushed[0]!.body)).toEqual({ body: "Someone mentioned you.", url: `/tasks/${t.id}`, tag: `task:${t.id}` });
    expect(pushed[0]!.headers).toMatchObject({ "Content-Encoding": "aes128gcm", TTL: "86400" });
    expect(pushed[0]!.headers.Authorization).toMatch(/^vapid t=/);
    expect(pushed[0]!.redirect).toBe("error");
    expect(Buffer.from(pushed[0]!.body).toString("latin1")).not.toContain("mentioned");
    expect(await drain()).toBe(0);
  });

  it("says who and what for someone who asks for that, and gathers several into one", async () => {
    await team.notices.save(james, { ...off, details: true });
    const t = await task("Order paint");
    await drain();
    expect(laptop.read(pushed[0]!.body).body).toBe("Maria Okonkwo mentioned you in Order paint");
    await task("One");
    await task("Two");
    expect(await drain()).toBe(1);
    expect(laptop.read(pushed[1]!.body)).toEqual({ body: "2 things are waiting for you.", url: "/inbox", tag: "waiting" });
    await team.notices.save(james, off);
    expect(t.title).toBe("Order paint");
  });

  it("leaves out what's been seen, done, muted, unwanted or made private since", async () => {
    const seen = await task("Seen");
    await team.inbox.markSeen(james, [{ kind: "task", id: seen.id }]);
    expect(await drain()).toBe(0);
    await task("Done");
    await team.inbox.setDone(james, (await team.inbox.list(james)).map((n) => n.id), true);
    expect(await drain()).toBe(0);

    const muted = await task("Muted");
    await team.notices.mute(james, { kind: "task", id: muted.id }, true);
    expect(await team.notices.muted(james, { kind: "task", id: muted.id })).toBe(true);
    expect((await team.notices.settings(james)).muted.map((m) => m.title)).toEqual(["Muted"]);
    expect(await drain()).toBe(0);
    expect((await team.inbox.list(james)).map((n) => n.about.title)).toContain("Muted");
    await team.notices.mute(james, { kind: "task", id: muted.id }, false);
    await team.tasks.comment(maria, muted.id, at(james));
    expect(await drain()).toBe(1);

    const note = await team.notes.create(maria, { title: "Open", text: at(james) });
    await team.notes.setPrivate(maria, note.id, true);
    expect(await drain()).toBe(0);

    const given = await team.tasks.create(maria, { title: "Finished already", assigneeId: james.user.id });
    await team.tasks.update(maria, given.id, { status: "done" });
    expect(await drain()).toBe(0);

    await team.notices.save(james, { ...off, kinds: ["direct"] as never });
    await task("Not wanted");
    expect(await drain()).toBe(0);
    await team.notices.save(james, off);
  });

  it("mutes a channel, or just one thread in it", async () => {
    const c = await team.chat.createChannel(maria, { name: "noise", isPrivate: false, memberIds: [james.user.id] });
    const root = await team.chat.post(maria, c.id, `${at(james)} first`);
    expect(await drain()).toBe(1);
    await team.notices.mute(james, { kind: "message", id: root.id }, true);
    const reply = await team.chat.post(maria, c.id, `${at(james)} again`, root.id);
    expect(await team.notices.muted(james, { kind: "message", id: reply.id })).toBe(true);
    expect(await drain()).toBe(0);
    await team.chat.post(maria, c.id, `${at(james)} elsewhere`);
    expect(await drain()).toBe(1);
    await team.notices.mute(james, { kind: "channel", id: c.id }, true);
    await team.chat.post(maria, c.id, `${at(james)} more`);
    expect(await drain()).toBe(0);
    const hidden = await team.chat.createChannel(maria, { name: "hidden", isPrivate: true, memberIds: [] });
    await expect(team.notices.mute(james, { kind: "channel", id: hidden.id }, true)).rejects.toMatchObject({ code: "not_found" });
  });

  it("waits until quiet hours are over, and never asks for delivery inside them", async () => {
    await team.notices.save(james, { ...off, quietFrom: 20 * 60, quietTo: 7 * 60 });
    morning(2, 22);
    await task("Late");
    await settle();
    later(6_000);
    expect(await team.notices.push()).toBe(0);
    time = new Date(Date.UTC(2031, 0, 3, 6, 59));
    expect(await team.notices.push()).toBe(0);
    time = new Date(Date.UTC(2031, 0, 3, 7, 0));
    expect(await team.notices.push()).toBe(1);
    time = new Date(Date.UTC(2031, 0, 3, 19, 30));
    await task("Just before");
    await settle();
    later(6_000);
    expect(await team.notices.push()).toBe(1);
    expect(pushed[1]!.headers.TTL).toBe("1794");
    await team.notices.save(james, off);
  });

  it("forgets browsers that have gone, tries again when a push service is away, and sends once with two workers", async () => {
    await team.notices.addDevice(james, phone.input);
    answers.set("phone", 410);
    await task("Both");
    expect(await drain()).toBe(1);
    expect((await team.notices.settings(james)).devices.map((d) => d.label)).toEqual(["laptop"]);

    answers.set("laptop", "away");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await task("Again");
    expect(await drain()).toBe(0);
    expect(JSON.stringify(log.mock.calls)).not.toContain("send/laptop");
    log.mockRestore();
    answers.clear();
    expect(await team.notices.push()).toBe(0);
    later(3_600_000);
    expect(await team.notices.push()).toBe(1);

    // Only the browser that missed it is tried again.
    await team.notices.addDevice(james, phone.input);
    answers.set("phone", 503);
    pushed.length = 0;
    await task("One each");
    expect(await drain()).toBe(1);
    answers.clear();
    pushed.length = 0;
    later(3_600_000);
    expect(await team.notices.push()).toBe(1);
    expect(pushed.map((p) => p.to)).toEqual(["phone"]);
    later(3_600_000);
    expect(await team.notices.push()).toBe(0);
    await team.notices.removeDevice(james, (await team.notices.settings(james)).devices.find((d) => d.label === "phone")!.id);

    pushed.length = 0;
    await task("Once");
    later();
    await Promise.all([team.notices.push(), team.notices.push(), team.notices.push()]);
    expect(pushed).toHaveLength(1);
  });

  it("only takes addresses of push services", async () => {
    for (const endpoint of ["http://fcm.googleapis.com/x", "https://localhost/x", "https://169.254.169.254/x", "https://fcm.googleapis.com.evil.test/x", "https://evilpush.apple.com.test/", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://xpush.services.mozilla.com.test/", "nonsense"])
      await expect(team.notices.addDevice(james, { ...laptop.input, endpoint })).rejects.toThrow("doesn't know");
    await expect(team.notices.addDevice(james, { ...laptop.input, p256dh: "abc" })).rejects.toMatchObject({ code: "invalid" });
    await team.notices.addDevice(lena, { ...phone.input, endpoint: "https://updates.push.services.mozilla.com/wpush/v2/x" });
  });

  it("gives a browser to whoever turned it on last, and forgets it when they sign out", async () => {
    const first = await team.notices.addDevice(james, laptop.input);
    const second = await team.notices.addDevice(lena, laptop.input);
    expect(second).not.toBe(first);
    expect((await team.notices.settings(james)).devices).toEqual([]);
    await team.notices.removeDevice(james, second);
    expect((await team.notices.settings(lena)).devices.map((d) => d.id)).toContain(second);

    // A new address is only taken for a browser that's still on, for the person it's on for.
    const moved = { ...laptop.input, endpoint: "https://fcm.googleapis.com/fcm/send/moved" };
    await expect(team.notices.renewDevice(james, second, moved)).rejects.toMatchObject({ code: "not_found" });
    await expect(team.notices.renewDevice(lena, second, { ...moved, endpoint: "https://localhost/x" })).rejects.toMatchObject({ code: "invalid" });
    await team.notices.renewDevice(lena, second, moved);
    expect((await h.pool.query("select endpoint from team_push_devices where id = $1", [second])).rows).toEqual([{ endpoint: moved.endpoint }]);
    await team.notices.forgetDevice(second);
    expect((await team.notices.settings(lena)).devices.map((d) => d.id)).not.toContain(second);
    await expect(team.notices.renewDevice(lena, second, moved)).rejects.toMatchObject({ code: "not_found" });
  });

  it("emails once a day what's still waiting, with a link that turns it off", async () => {
    morning(10, 7);
    await team.notices.save(lena, { ...off, digest: true });
    const t = await task("Paint <b>it</b>", at(lena));
    expect(await team.notices.sendDigests()).toBe(0);
    morning(10);
    expect(await team.notices.sendDigests()).toBe(1);
    expect(await team.notices.sendDigests()).toBe(0);
    const [m] = mails;
    expect(m).toMatchObject({ to: lena.user.email, subject: "1 thing is waiting for you" });
    expect(m!.text).toContain("Mentions: 1");
    expect(m!.text + m!.html).not.toContain("Paint");
    const url = new URL(m!.unsubscribeUrl!);
    expect(url.origin + url.pathname).toBe("https://team.us.test/api/notifications/off");
    expect(m!.text).toContain(url.href);

    // The same thing isn't said every day.
    morning(11);
    expect(await team.notices.sendDigests()).toBe(0);
    await team.notices.save(lena, { ...off, digest: true, details: true });
    await team.tasks.comment(maria, t.id, `${at(lena)} still`);
    await h.pool.query("update team_notifications set created_at = $1 where read_at is null", [new Date(time.getTime() + 1000)]);
    morning(12);
    expect(await team.notices.sendDigests()).toBe(1);
    expect(mails[1]!.html).toContain("&#60;b&#62;");
    expect(mails[1]!.text).toContain(`https://team.us.test/tasks/${t.id}`);

    const token = url.searchParams.get("t")!;
    for (const wrong of ["", "x.y", `${token}x`, `${Buffer.from(JSON.stringify([maria.workspaceId, maria.user.id])).toString("base64url")}.${token.split(".")[1]}`]) expect([team.notices.isOffLink(wrong), await team.notices.turnOff(wrong)]).toEqual([false, false]);
    expect(team.notices.isOffLink(token)).toBe(true);
    expect((await team.notices.settings(lena)).settings.digest).toBe(true);
    expect(await team.notices.turnOff(token)).toBe(true);
    expect((await team.notices.settings(lena)).settings.digest).toBe(false);
    await task("After", at(lena));
    morning(13);
    expect(await team.notices.sendDigests()).toBe(0);
  });

  it("holds the email for quiet hours, tries again when mail is down, and sends one with two workers", async () => {
    morning(20, 7);
    await team.notices.save(lena, { ...off, digest: true, quietFrom: 0, quietTo: 9 * 60 });
    await task("Something", at(lena));
    morning(20);
    expect(await team.notices.sendDigests()).toBe(0);
    morning(20, 9);
    mailFails = new MailError("unavailable", "Away.");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await team.notices.sendDigests()).toBe(0);
    log.mockRestore();
    mailFails = null;
    expect(await team.notices.sendDigests()).toBe(0);
    later(31 * 60_000);
    await Promise.all([team.notices.sendDigests(), team.notices.sendDigests()]);
    expect(mails).toHaveLength(1);

    // One that's refused for good isn't counted as sent, or tried again that day.
    morning(21, 9);
    await task("Another", at(lena));
    await settle();
    later();
    mailFails = new MailError("refused", "No.");
    const quietly = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await team.notices.sendDigests()).toBe(0);
    expect(quietly).toHaveBeenCalled();
    quietly.mockRestore();
    mailFails = null;
    later(3_600_000);
    expect(await team.notices.sendDigests()).toBe(0);
  });

  it("checks settings, and keeps each person's to themselves", async () => {
    await expect(team.notices.save(james, { ...off, quietFrom: 60 })).rejects.toMatchObject({ code: "invalid" });
    await expect(team.notices.save(james, { ...off, quietFrom: 60, quietTo: 60 })).rejects.toMatchObject({ code: "invalid" });
    await expect(team.notices.save(james, { ...off, digestHour: 24 })).rejects.toMatchObject({ code: "invalid" });
    await team.notices.save(james, { ...off, kinds: ["direct", "nonsense"] as never });
    expect((await team.notices.settings(james)).settings.kinds).toEqual(["direct"]);
    expect((await team.notices.settings(other)).settings.kinds).not.toEqual(["direct"]);
  });
});
