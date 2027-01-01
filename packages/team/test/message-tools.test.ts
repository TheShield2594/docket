import { afterAll, describe, expect, it } from "vitest";
import { createLiveBus } from "../src/server/live";
import { groupToken, mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;

describe.skipIf(!h)("what people do with messages", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const { chat } = team ?? ({} as Setup["team"]);
  const missing = { code: "not_found" };
  const soon = () => new Date(Date.now() + 60_000);
  const past = () => new Date(Date.now() + 120_000);
  const inboxOf = async (s: typeof maria, type: string) => (await team.inbox.list(s)).filter((n) => n.type === type);
  const find = async (s: typeof maria, q: string) => (await chat.find(s, q, "UTC")).messages.map((m) => m.body);

  it("finds messages by who, where, when and what's in them", async () => {
    const c = await chat.createChannel(maria, { name: "desk" });
    const near = await chat.createChannel(maria, { name: "desk-two" });
    const root = await chat.post(maria, c.id, "the lease is at https://example.org");
    await chat.post(james, c.id, "thanks for the lease", root.id);
    await chat.post(james, near.id, "another lease");
    await chat.post(james, near.id, `lease scan ${mentionToken({ kind: "file", id: "fil_x", label: "scan.pdf" })}`);
    await h.pool.query("update team_messages set created_at = '2026-01-05T23:30:00Z' where body = 'another lease'");
    expect(await find(maria, "lease in:#desk")).toEqual(["thanks for the lease", "the lease is at https://example.org"]);
    expect(await find(maria, "in:desk is:thread from:james")).toEqual(["thanks for the lease"]);
    expect(await find(james, "from:me lease before:2026-02-01")).toEqual(["another lease"]);
    expect(await find(maria, "has:link")).toEqual(["the lease is at https://example.org"]);
    expect((await find(maria, "has:file")).length).toBe(1);
    expect(await find(maria, 'from:james "for the"')).toEqual(["thanks for the lease"]);
    expect(await find(maria, "from:nobody lease")).toEqual([]);
    expect(await find(maria, "in:nowhere lease")).toEqual([]);
    expect(await find(maria, "")).toEqual([]);
    // Days begin where the person is.
    expect((await chat.find(maria, "lease after:2026-01-06 before:2026-01-07", "Asia/Tokyo")).messages).toHaveLength(1);
    expect(await find(maria, "lease after:2026-01-06 before:2026-01-07")).toEqual([]);
  });

  it("never finds or places what someone can't see", async () => {
    const dm = await chat.openDm(maria, [james.user.id]);
    const secret = await chat.createChannel(maria, { name: "secret", isPrivate: true });
    const a = await chat.post(maria, dm.id, "hidden words here");
    const b = await chat.post(maria, secret.id, "hidden words there");
    expect(await find(james, "hidden words")).toEqual(["hidden words here"]);
    for (const q of ["hidden words", "in:secret", "from:maria hidden", "in:maria"]) expect((await find(lena, q)).filter((x) => x.startsWith("hidden"))).toEqual([]);
    expect(await find(other, "hidden")).toEqual([]);
    for (const m of [a, b]) {
      expect(await chat.place(lena, m.channelId, m.id)).toBeNull();
      for (const run of [() => chat.pin(lena, m.id, true), () => chat.save(lena, m.id, true), () => chat.remind(lena, m.id, soon()), () => chat.forward(lena, m.id, { channelId: dm.id, confirmed: true })]) await expect(run()).rejects.toMatchObject(missing);
      expect(await chat.forwardable(lena, m.id)).toBeNull();
    }
    await expect(chat.pins(lena, secret.id)).rejects.toMatchObject(missing);
    // A message is only ever placed in its own channel.
    expect(await chat.place(maria, dm.id, b.id)).toBeNull();
  });

  it("opens a page around a message, also from inside a thread", async () => {
    const c = await chat.createChannel(maria, { name: "busy" });
    const all = [];
    for (let i = 0; i < 80; i++) all.push(await chat.post(maria, c.id, String(i)));
    const reply = await chat.post(james, c.id, "in there", all[30]!.id);
    expect(await chat.place(maria, c.id, reply.id)).toEqual({ root: all[30]!.id, isReply: true });
    const page = await chat.messages(maria, c.id, undefined, all[30]!.id);
    expect([page.messages[0]!.body, page.messages.at(-1)!.body, page.more, page.newer]).toEqual(["5", "55", true, true]);
    expect(page.messages.map((m) => m.id)).toContain(all[30]!.id);
    const end = await chat.messages(maria, c.id, undefined, all[79]!.id);
    expect([end.messages.at(-1)!.body, end.newer]).toEqual(["79", false]);
    expect((await chat.messages(maria, c.id)).newer).toBe(false);
    expect((await team.search(maria, "in there"))[0]!.href).toBe(`/chat/${c.id}?thread=${all[30]!.id}&at=${reply.id}`);
  });

  it("shows pins to the channel, and saved ones only to whoever saved them", async () => {
    const c = await chat.createChannel(maria, { name: "pins" });
    const m = await chat.post(maria, c.id, "door code");
    await chat.pin(james, m.id, true);
    await chat.pin(maria, m.id, true);
    await chat.save(lena, m.id, true);
    expect((await chat.pins(lena, c.id)).map((p) => [p.body, p.pinnedBy, p.saved])).toEqual([["door code", james.user.name, true]]);
    expect((await chat.pins(maria, c.id))[0]!.saved).toBe(false);
    expect((await chat.saved(maria)).saved).toEqual([]);
    expect((await chat.saved(lena)).saved.map((x) => x.href)).toEqual([`/chat/${c.id}?at=${m.id}`]);
    await chat.remove(maria, m.id);
    expect(await chat.pins(maria, c.id)).toEqual([]);
    expect((await chat.saved(lena)).saved).toEqual([]);
  });

  it("forgets what was kept from a channel someone is no longer in", async () => {
    const c = await chat.createChannel(maria, { name: "leaving", isPrivate: true, memberIds: [james.user.id] });
    const m = await chat.post(maria, c.id, "still here?");
    await chat.save(james, m.id, true);
    await chat.remind(james, m.id, soon());
    await chat.leave(james, c.id);
    expect(await chat.saved(james)).toEqual({ saved: [], reminders: [] });
    await chat.remindDue(past());
    expect(await inboxOf(james, "remindme")).toEqual([]);
  });

  it("reminds once, and only whoever asked, whatever they keep out of their inbox", async () => {
    const c = await chat.createChannel(maria, { name: "reminders" });
    const m = await chat.post(maria, c.id, "ring the plumber");
    await team.inbox.saveRules(maria, { offTypes: ["remindme", "reply"], offSources: ["chat"], pinned: [] });
    await expect(chat.remind(maria, m.id, new Date(0))).rejects.toMatchObject({ code: "invalid" });
    await chat.remind(maria, m.id, new Date(Date.now() + 3_600_000));
    await chat.remind(maria, m.id, soon());
    expect((await chat.saved(maria)).reminders.map((r) => r.body)).toEqual(["ring the plumber"]);
    expect(await chat.remindDue()).toBe(0);
    const [a, b] = await Promise.all([chat.remindDue(past()), chat.remindDue(past())]);
    expect(a + b).toBe(1);
    expect((await inboxOf(maria, "remindme")).map((n) => [n.excerpt, n.about.id, n.actorName])).toEqual([["ring the plumber", m.id, null]]);
    expect(await inboxOf(james, "remindme")).toEqual([]);
    await chat.remind(maria, m.id, soon());
    await chat.remind(maria, m.id, null);
    expect(await chat.remindDue(past())).toBe(0);
    await team.inbox.saveRules(maria, { offTypes: [], offSources: [], pinned: [] });
  });

  it("sends a scheduled message once, at its time, as its author", async () => {
    const c = await chat.createChannel(maria, { name: "later" });
    const root = await chat.post(maria, c.id, "agenda");
    await expect(chat.schedule(james, c.id, "x", new Date(0))).rejects.toMatchObject({ code: "invalid" });
    const x = await chat.schedule(james, c.id, "first draft", soon(), root.id);
    expect((await chat.scheduled(james)).map((s) => [s.where, s.replyTo])).toEqual([["#later", "agenda"]]);
    expect(await chat.scheduled(maria)).toEqual([]);
    await expect(chat.reschedule(maria, x.id, { body: "mine now", sendAt: soon() })).rejects.toMatchObject(missing);
    await expect(chat.cancelScheduled(maria, x.id)).rejects.toMatchObject(missing);
    await chat.reschedule(james, x.id, { body: "final words", sendAt: soon() });
    expect(await chat.sendDue()).toBe(0);
    const [a, b] = await Promise.all([chat.sendDue(past()), chat.sendDue(past())]);
    expect(a + b).toBe(1);
    expect((await chat.thread(maria, c.id, root.id)).replies.map((m) => [m.body, m.authorId])).toEqual([["final words", james.user.id]]);
    expect(await chat.scheduled(james)).toEqual([]);
    await expect(chat.cancelScheduled(james, x.id)).rejects.toMatchObject(missing);
    const y = await chat.schedule(james, c.id, "never", soon());
    await chat.cancelScheduled(james, y.id);
    expect(await chat.sendDue(past())).toBe(0);
    const z = await chat.schedule(james, c.id, "now after all", soon());
    await chat.sendScheduledNow(james, z.id);
    expect(await chat.sendDue(past())).toBe(0);
  });

  it("keeps a scheduled message that can't be sent, and says why", async () => {
    const c = await chat.createChannel(maria, { name: "closed", isPrivate: true, memberIds: [james.user.id] });
    await chat.schedule(james, c.id, "too late", soon());
    const fine = await chat.createChannel(maria, { name: "open-later" });
    await chat.schedule(james, fine.id, "this one goes", new Date(Date.now() + 90_000));
    await chat.leave(james, c.id);
    expect(await chat.sendDue(past())).toBe(1);
    expect((await chat.scheduled(james)).map((x) => [x.body, x.where, !!x.problem])).toEqual([["too late", "a conversation you're no longer in", true]]);
    expect(await chat.sendDue(past())).toBe(0);
    expect((await chat.messages(maria, c.id)).messages).toEqual([]);
  });

  it("forwards with a link back, without calling anyone or naming a private place", async () => {
    const open = await chat.createChannel(maria, { name: "source" });
    const closed = await chat.createChannel(maria, { name: "hush-hush", isPrivate: true });
    const to = await chat.createChannel(maria, { name: "target" });
    const m = await chat.post(maria, open.id, `hello ${mentionToken({ kind: "user", id: james.user.id, label: "James" })}\nsecond line`);
    const before = (await inboxOf(james, "mention")).length;
    const sent = await chat.forward(maria, m.id, { channelId: to.id, note: "FYI" });
    expect(sent.body).toBe(`FYI\n\nForwarded from ${maria.user.name} in #source: ${mentionToken({ kind: "message", id: m.id, label: "original message" })}\n\n> hello James\n> second line`);
    expect((await inboxOf(james, "mention")).length).toBe(before);
    const p = await chat.post(maria, closed.id, "between us");
    await expect(chat.forward(maria, p.id, { channelId: to.id })).rejects.toThrow("in private");
    expect((await chat.forward(maria, p.id, { channelId: to.id, confirmed: true })).body).not.toContain("hush");
  });

  it("tells those who follow a thread, and not those who stopped", async () => {
    const c = await chat.createChannel(maria, { name: "threads" });
    const root = await chat.post(maria, c.id, "who's in?");
    const about = async (s: typeof maria) => (await inboxOf(s, "reply")).filter((n) => n.entityId === root.id).length;
    await chat.follow(lena, root.id, true);
    await chat.follow(maria, root.id, false);
    const following = async (s: typeof maria) => (await chat.thread(s, c.id, root.id)).following;
    expect([await following(lena), await following(maria), await following(james)]).toEqual([true, false, false]);
    await chat.post(james, c.id, "me", root.id);
    expect([await about(lena), await about(maria), await about(james)]).toEqual([1, 0, 0]);
    await chat.post(maria, c.id, "good", root.id);
    expect(await following(maria)).toBe(true);
    await chat.post(james, c.id, "see you", root.id);
    expect(await about(maria)).toBe(1);
    const closed = await chat.createChannel(maria, { name: "threads-closed", isPrivate: true });
    await expect(chat.follow(lena, (await chat.post(maria, closed.id, "x")).id, true)).rejects.toMatchObject(missing);
  });

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const fileIn = (body: string) => /\]\(file:(\w+)\)/.exec(body)![1]!;

  it("forwards the files of a private conversation as copies the people there can open", async () => {
    const dm = await chat.openDm(maria, [james.user.id]);
    const to = await chat.createChannel(maria, { name: "with-files" });
    const closed = await chat.createChannel(maria, { name: "with-files-closed", isPrivate: true });
    const { file } = await team.files.upload(maria, { name: "plan.png", bytes: png, home: dm.id });
    const { file: own } = await team.files.upload(maria, { name: "own.png", bytes: png, home: "private" });
    const at = (f: typeof file) => mentionToken({ kind: "file", id: f.id, label: f.name });
    const m = await chat.post(maria, dm.id, `see ${at(file)} and ${at(own)}`);
    await expect(chat.forward(james, m.id, { channelId: to.id })).rejects.toThrow("in private");
    const sent = await chat.forward(james, m.id, { channelId: to.id, confirmed: true });
    const copy = fileIn(sent.body);
    expect(copy).not.toBe(file.id);
    expect((await team.files.get(lena, copy)).file).toMatchObject({ name: "plan.png", mimeType: "image/png", createdBy: james.user.id });
    await expect(team.files.get(lena, file.id)).rejects.toMatchObject(missing);
    // One that's only its owner's stays that way.
    expect(sent.body).toContain(own.id);
    await expect(team.files.get(james, own.id)).rejects.toMatchObject(missing);
    // In another private place, the copy is for the people there.
    const there = fileIn((await chat.forward(maria, m.id, { channelId: closed.id, confirmed: true })).body);
    expect((await team.files.get(maria, there)).file.channelId).toBe(closed.id);
    await expect(team.files.get(james, there)).rejects.toMatchObject(missing);
    // Back to where it was said, there's nothing to copy.
    expect(fileIn((await chat.forward(maria, m.id, { channelId: dm.id })).body)).toBe(file.id);
  });

  it("copies nothing when a message can't be forwarded, or by someone who can't add files", async () => {
    const dm = await chat.openDm(maria, [lena.user.id]);
    const to = await chat.createChannel(maria, { name: "no-files" });
    const secret = await chat.createChannel(maria, { name: "no-files-closed", isPrivate: true });
    const { file } = await team.files.upload(maria, { name: "keep.png", bytes: png, home: dm.id });
    const m = await chat.post(maria, dm.id, mentionToken({ kind: "file", id: file.id, label: file.name }));
    const n = async () => Number((await h.pool.query("select count(*) from team_files where name = 'keep.png'")).rows[0].count);
    await expect(chat.forward(maria, m.id, { channelId: to.id, confirmed: true, note: "x".repeat(20_000) })).rejects.toThrow("too long");
    await expect(chat.forward(lena, m.id, { channelId: secret.id, confirmed: true })).rejects.toMatchObject(missing);
    expect(await n()).toBe(1);
    expect(fileIn((await chat.forward(lena, m.id, { channelId: to.id, confirmed: true })).body)).toBe(file.id);
    expect(await n()).toBe(1);
    // Copies that turn out not to be needed go again.
    const copies = await team.files.copyFrom(maria, [file.id], dm.id, to.id);
    expect(await n()).toBe(2);
    await team.files.takeBack(maria, [...copies.values()]);
    expect(await n()).toBe(1);
  });

  it("shows pictures in place only to those who may see them", async () => {
    const dm = await chat.openDm(maria, [james.user.id]);
    const { file } = await team.files.upload(maria, { name: "a.png", bytes: png, home: dm.id });
    const { file: words } = await team.files.upload(maria, { name: "b.png", bytes: new TextEncoder().encode("not a picture"), home: dm.id });
    const ids = [file.id, words.id, "fle_nothing"];
    expect([...(await team.files.pictures(james, ids)).values()]).toEqual([{ id: file.id, name: "a.png", version: 1 }]);
    for (const s of [lena, other]) expect((await team.files.pictures(s, ids)).size).toBe(0);
  });

  it("takes any one emoji as a reaction, and nothing else", async () => {
    const c = await chat.createChannel(maria, { name: "faces" });
    const m = await chat.post(maria, c.id, "well?");
    const all = ["🦄", "👩‍💻", "🏴‍☠️", "🇫🇷", "1️⃣", "👍🏽"];
    for (const e of all) await chat.react(james, m.id, e);
    for (const e of ["", "x", "1", "🦄🦄", "🦄 ", "<b>"]) await expect(chat.react(james, m.id, e)).rejects.toMatchObject({ code: "invalid" });
    expect((await chat.messages(maria, c.id)).messages[0]!.reactions.map((r) => r.emoji).sort()).toEqual([...all].sort());
    for (let i = 0; i < 24; i++) await chat.react(james, m.id, String.fromCodePoint(0x1f400 + i));
    await expect(chat.react(maria, m.id, "🚀")).rejects.toThrow("30 different");
    await chat.react(maria, m.id, "🦄");
  });

  it("counts replies as unread for those who hear about the thread, until the channel is read", async () => {
    const c = await chat.createChannel(maria, { name: "counting", memberIds: [james.user.id, lena.user.id] });
    const unread = async (s: typeof maria, id = c.id) => (await chat.channels(s)).find((x) => x.id === id)!.unread;
    const read = async (s: typeof maria, id = c.id) => chat.markRead(s, id, (await chat.messages(s, id)).latest!);
    const root = await chat.post(maria, c.id, "who's in?");
    for (const s of [james, lena]) await read(s);
    const reply = await chat.post(james, c.id, "me", root.id);
    expect([await unread(maria), await unread(lena), await unread(james)]).toEqual([1, 0, 0]);
    expect((await chat.messages(maria, c.id)).latest).toBe(reply.id);
    for (const s of [maria, lena]) await read(s);
    expect(await unread(maria)).toBe(0);
    await chat.follow(lena, root.id, true);
    await chat.follow(maria, root.id, false);
    await chat.post(james, c.id, "still me", root.id);
    expect([await unread(maria), await unread(lena)]).toEqual([0, 1]);
    await chat.post(lena, c.id, "me too", root.id);
    expect(await unread(james)).toBe(1);
    const dm = await chat.openDm(maria, [lena.user.id]);
    const first = await chat.post(maria, dm.id, "hi");
    await read(lena, dm.id);
    await chat.post(maria, dm.id, "are you there?", first.id);
    expect(await unread(lena, dm.id)).toBe(1);
  });

  it("marks a message unread again, for that person only", async () => {
    const c = await chat.createChannel(maria, { name: "again", memberIds: [james.user.id, lena.user.id] });
    const unread = async (s: typeof maria) => (await chat.channels(s)).find((x) => x.id === c.id)!.unread;
    const first = await chat.post(maria, c.id, "one");
    const own = await chat.post(james, c.id, "mine");
    const last = await chat.post(maria, c.id, "two");
    for (const s of [james, lena]) await chat.markRead(s, c.id, last.id);
    await chat.markUnread(james, last.id);
    expect(await unread(james)).toBe(1);
    await chat.markUnread(james, first.id);
    expect(await unread(james)).toBe(2);
    expect(await unread(lena)).toBe(0);
    expect((await chat.channels(james)).find((x) => x.id === c.id)!.readAt!.getTime()).toBeLessThan(first.createdAt.getTime());
    await expect(chat.markUnread(james, own.id)).rejects.toMatchObject({ code: "invalid" });
    await chat.leave(lena, c.id);
    await expect(chat.markUnread(lena, last.id)).rejects.toMatchObject({ code: "invalid" });
    const secret = await chat.createChannel(maria, { name: "again-secret", isPrivate: true });
    await expect(chat.markUnread(james, (await chat.post(maria, secret.id, "x")).id)).rejects.toMatchObject(missing);
  });

  it("calls everyone in a channel, or those who are active", async () => {
    const c = await chat.createChannel(maria, { name: "all-hands", isPrivate: true, memberIds: [james.user.id] });
    const about = async (s: typeof maria, id: string) => (await inboxOf(s, "mention")).filter((n) => n.entityId === id).length;
    const all = await chat.post(maria, c.id, `${groupToken("channel")} hello`);
    expect([await about(james, all.id), await about(lena, all.id), await about(maria, all.id)]).toEqual([1, 0, 0]);
    expect((await inboxOf(james, "mention")).find((n) => n.entityId === all.id)!.excerpt).toBe("@channel hello");
    // Mentioned by name as well, someone hears of it once.
    const both = await chat.post(maria, c.id, `${groupToken("channel")} ${mentionToken({ kind: "user", id: james.user.id, label: "James" })}`);
    expect(await about(james, both.id)).toBe(1);

    await chat.addMembers(maria, c.id, [lena.user.id]);
    await team.presence.here(lena);
    await team.presence.here(james, new Date(Date.now() - 5 * 60_000));
    expect(await team.presence.online(maria)).toEqual([lena.user.id]);
    expect(await team.presence.online(other)).toEqual([]);
    const here = await chat.post(maria, c.id, `${groupToken("here")} lunch`);
    expect([await about(james, here.id), await about(lena, here.id)]).toEqual([0, 1]);

    // Not in a thread, and not again when it's passed on.
    const reply = await chat.post(maria, c.id, `${groupToken("channel")} psst`, all.id);
    expect(await about(james, reply.id)).toBe(0);
    const open = await chat.createChannel(maria, { name: "all-open", memberIds: [james.user.id] });
    const passed = await chat.forward(maria, all.id, { channelId: open.id, confirmed: true });
    expect(passed.body).toContain("@channel hello");
    expect(await about(james, passed.id)).toBe(0);
  });

  it("tells whoever wrote a message about reactions to it", async () => {
    const c = await chat.createChannel(maria, { name: "claps", memberIds: [james.user.id, lena.user.id] });
    const m = await chat.post(maria, c.id, "we did it");
    const told = async () => (await inboxOf(maria, "reaction")).filter((n) => n.entityId === m.id).map((n) => [n.actorId, n.excerpt]);
    await chat.react(maria, m.id, "👍");
    expect(await told()).toEqual([]);
    await chat.react(james, m.id, "🎉");
    await chat.react(lena, m.id, "❤️");
    expect(await told()).toEqual([[lena.user.id, "❤️ we did it"]]);
    await chat.react(lena, m.id, "❤️");
    expect(await told()).toEqual([[james.user.id, "🎉 we did it"]]);
    await chat.react(james, m.id, "🎉");
    expect(await told()).toEqual([]);
  });

  it("says who is typing to the others there, and to nobody else", async () => {
    const bus = createLiveBus(h);
    const got: string[] = [];
    let guests = 0;
    let changes = 0;
    const dm = await chat.openDm(maria, [james.user.id]);
    const stop = [...(await Promise.all(Object.entries({ maria, james, lena, other }).map(([name, s]) => bus.subscribe(s, (e) => e.data && got.push(`${name} ${e.id} ${(JSON.parse(e.data) as { typing: string }).typing}`))))), await bus.watchChannel(maria.workspaceId, dm.id, () => guests++), await bus.subscribe(james, (e) => void (e.data === undefined && e.id === dm.id && changes++))];
    await chat.typing(maria, dm.id);
    await expect(chat.typing(lena, dm.id)).rejects.toMatchObject(missing);
    await chat.post(maria, dm.id, "there");
    // Events come in order, so by then the typing has been heard of too.
    await expect.poll(() => changes, { timeout: 3000 }).toBe(1);
    expect(guests).toBe(1);
    expect(got).toEqual([`james ${dm.id} ${maria.user.id}`]);
    stop.forEach((x) => x());
    await bus.close();
  });

  it("says which replies aren't shown in place, who spoke last, and when someone last reacted", async () => {
    const dm = await chat.openDm(maria, [lena.user.id]);
    const root = await chat.post(maria, dm.id, "root");
    const replies = [];
    for (const x of ["one", "two", "three"]) replies.push(await chat.post(lena, dm.id, x, root.id));
    const seen = async (s: typeof maria) => {
      const p = await chat.messages(s, dm.id);
      return { ...p, m: p.messages.find((x) => x.id === root.id)! };
    };
    const hers = await seen(maria);
    expect(hers.m.replies.map((r) => r.body)).toEqual(["one", "two"]);
    expect(hers.m.laterReplies).toEqual([{ id: replies[2]!.id, mine: false, deletedAt: null, createdAt: replies[2]!.createdAt }]);
    // The last thing said was a reply, though the last message was someone else's.
    expect([hers.latestMine, (await seen(lena)).latestMine]).toEqual([false, true]);
    expect(hers.m.reactedAt).toBeNull();
    await chat.react(lena, root.id, "👍");
    const first = (await seen(maria)).m.reactedAt!;
    await chat.react(lena, root.id, "👍");
    await new Promise((r) => setTimeout(r, 5));
    await chat.react(lena, root.id, "👍");
    expect((await seen(maria)).m.reactedAt!.getTime()).toBeGreaterThan(first.getTime());
  });

  it("removes copies again also when their place can't be seen any more, but nobody else's", async () => {
    const from = await chat.createChannel(maria, { name: "copy-from", isPrivate: true });
    const to = await chat.createChannel(maria, { name: "copy-to", isPrivate: true, memberIds: [james.user.id] });
    const { file } = await team.files.upload(maria, { name: "a.txt", bytes: new TextEncoder().encode("hi"), home: from.id });
    const ids = [...(await team.files.copyFrom(maria, [file.id], from.id, to.id)).values()];
    await chat.leave(maria, to.id);
    await team.files.takeBack(james, ids);
    expect((await team.files.get(james, ids[0]!)).file.name).toBe("a.txt");
    await team.files.takeBack(maria, ids);
    await expect(team.files.get(james, ids[0]!)).rejects.toMatchObject({ code: "not_found" });
  });

  it("renames a channel, for whoever looks after it", async () => {
    const c = await chat.createChannel(james, { name: "plans", memberIds: [lena.user.id] });
    await chat.createChannel(maria, { name: "plans-taken" });
    await expect(chat.updateChannel(lena, c.id, { name: "mine", topic: "" })).rejects.toMatchObject({ code: "invalid" });
    await expect(chat.updateChannel(james, c.id, { name: "plans-taken", topic: "" })).rejects.toMatchObject({ code: "conflict" });
    await chat.updateChannel(james, c.id, { name: "Plans 2027", topic: "next year" });
    const seen = async (s: typeof maria) => (await chat.channels(s)).find((x) => x.id === c.id)!;
    expect(await seen(lena)).toMatchObject({ name: "plans-2027", topic: "next year", canManage: false });
    expect((await chat.messages(lena, c.id)).messages.at(-1)!.body).toBe("Renamed this channel from #plans to #plans-2027.");
    // An admin can too, and changing only what it's for isn't announced.
    await chat.updateChannel(maria, c.id, { name: "plans-2027", topic: "later" });
    expect((await chat.messages(lena, c.id)).messages).toHaveLength(1);
    const dm = await chat.openDm(maria, [james.user.id]);
    await expect(chat.updateChannel(maria, dm.id, { name: "x", topic: "" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("archives a channel: to read, but not to write in", async () => {
    const c = await chat.createChannel(james, { name: "old-news", memberIds: [lena.user.id] });
    const m = await chat.post(james, c.id, "the archive remembers");
    await expect(chat.archive(lena, c.id, true)).rejects.toMatchObject({ code: "invalid" });
    await chat.archive(james, c.id, true);
    expect((await chat.channels(lena)).find((x) => x.id === c.id)).toMatchObject({ unread: 0, archivedByName: james.user.name });
    for (const run of [() => chat.post(lena, c.id, "hi"), () => chat.post(lena, c.id, "hi", m.id), () => chat.react(lena, m.id, "👍"), () => chat.edit(james, m.id, "changed"), () => chat.schedule(lena, c.id, "hi", past()), () => chat.updateChannel(james, c.id, { name: "newer", topic: "" })]) await expect(run()).rejects.toThrow("archived");
    await expect(chat.forward(maria, (await chat.post(maria, (await chat.createChannel(maria, { name: "from-here" })).id, "x")).id, { channelId: c.id })).rejects.toThrow("archived");
    expect(await find(lena, "archive remembers")).toEqual(["the archive remembers"]);
    await chat.archive(james, c.id, false);
    await chat.post(lena, c.id, "back");
    await chat.edit(james, m.id, "the archive remembers it");
    expect((await chat.messages(lena, c.id)).messages.map((x) => x.body)).toEqual(["the archive remembers it", "Archived this channel.", "Took this channel out of the archive.", "back"]);
  });

  it("lets nothing in while a channel is being archived", async () => {
    const c = await chat.createChannel(maria, { name: "closing" });
    const held = await h.pool.connect();
    try {
      await held.query("begin");
      await held.query("update team_channels set archived_at = now() where id = $1", [c.id]);
      const late = chat.post(maria, c.id, "just in time?").then(() => "posted", (e: Error) => e.message);
      await expect.poll(async () => (await h.pool.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount, { timeout: 3000 }).toBeGreaterThan(0);
      await held.query("commit");
      expect(await late).toContain("archived");
    } finally {
      held.release();
    }
    expect((await chat.messages(maria, c.id)).messages).toEqual([]);
  });
});
