import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createLiveBus, tables } from "../src/server";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;
describe.skipIf(!h)("guests", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  let shared = "";
  let secretId = "";
  const invite = async (x: object = {}, channel = shared) => team.guests.join(await team.guests.invite(james, channel, { name: "Ada", days: 7, seesAll: false, ...x }));
  const texts = async (g: { id: string; secret: string }) => (await team.guests.read(g.id, g.secret)).messages.flatMap((m) => [m.text, ...m.replies.map((r) => r.text)]);

  beforeAll(async () => {
    if (!h) return;
    shared = (await team.chat.createChannel(james, { name: "launch", isPrivate: true, memberIds: [maria.user.id] })).id;
    secretId = (await team.chat.createChannel(james, { name: "internal" })).id;
    await team.chat.post(maria, secretId, "Internal only");
    await team.chat.post(maria, shared, "Before the guest");
  });

  it("read only their channel, from when they were invited", async () => {
    const ada = await invite();
    expect(await texts(ada)).toEqual([]);
    const note = await team.notes.create(maria, { title: "Layoffs plan" });
    await team.chat.post(maria, shared, `Hello @[Maria Okonkwo](user:${maria.user.id}), see @[Layoffs plan](note:${note.id}) and !@[Salaries](database:db_1)`);
    const seen = await team.guests.read(ada.id, ada.secret);
    expect(seen).toMatchObject({ channel: "launch", name: "Ada", messages: [{ by: "Maria Okonkwo", guest: false, mine: false, text: "Hello @Maria Okonkwo, see (note only members can see) and !(database only members can see)" }] });
    expect(JSON.stringify(seen)).not.toMatch(/Layoffs|Salaries|Internal only|Before the guest|internal|usr_|example\.test/);
    // An older message can't be reached by paging or replying to it.
    const [old] = await h.db.select().from(tables.messages).where(eq(tables.messages.body, "Before the guest"));
    const [elsewhere] = await h.db.select().from(tables.messages).where(eq(tables.messages.body, "Internal only"));
    for (const m of [old!, elsewhere!]) {
      await expect(team.guests.post(ada.id, ada.secret, "hi", m.id)).rejects.toMatchObject({ code: "not_found" });
      expect(JSON.stringify(await team.guests.read(ada.id, ada.secret, m.id))).not.toContain(m.body);
    }
    const all = await invite({ name: "Bo", seesAll: true });
    expect((await texts(all))[0]).toBe("Before the guest");
  });

  it("aren't anyone in the workspace", async () => {
    const ada = await invite();
    const as = { user: { id: ada.id, name: "Ada", email: "" }, workspaceId: maria.workspaceId };
    await expect(team.search(as, "a")).rejects.toThrow();
    await expect(team.chat.channels(as)).rejects.toThrow();
    await expect(team.chat.messages(as, shared)).rejects.toThrow();
    await expect(team.tasks.list(as)).rejects.toThrow();
    expect(await team.search(maria, "Ada")).toEqual([]);
    // What a link points at isn't what a message says, though its label is.
    expect(await team.search(maria, maria.user.id)).toEqual([]);
    expect(await team.search(maria, "db_1")).toEqual([]);
    expect(await team.search(maria, "salaries")).toMatchObject([{ kind: "message" }]);
  });

  it("say things members see as a guest's, and nothing more", async () => {
    const ada = await invite();
    const root = await team.chat.post(maria, shared, "Questions?");
    const task = await team.tasks.create(james, { title: "T" });
    await team.guests.post(ada.id, ada.secret, `Yes @[x](user:${james.user.id}) @[T](task:${task.id}) https://github.com/a/b/pull/9`, root.id);
    const { replies } = await team.chat.thread(maria, shared, root.id);
    expect(replies).toMatchObject([{ authorName: "Ada (guest)", mine: false, body: "Yes x T https://github.com/a/b/pull/9" }]);
    expect((await team.tasks.get(james, task.id)).linked).toEqual([]);
    expect(await h.db.select().from(tables.pulls)).toEqual([]);
    expect((await team.inbox.list(maria)).filter((n) => n.type === "reply")).toMatchObject([{ excerpt: expect.stringMatching(/^Ada \(guest\): Yes x/) as string, actorName: null }]);
    expect((await team.inbox.list(james)).some((n) => n.type === "mention")).toBe(false);
    expect((await team.chat.channels(james)).find((c) => c.id === shared)!.memberIds).toHaveLength(2);

    await team.guests.post(ada.id, ada.secret, "Oops");
    const bo = await invite({ name: "Bo" });
    const mine = (await team.guests.read(ada.id, ada.secret)).messages.at(-1)!;
    expect(mine).toMatchObject({ mine: true, guest: true, text: "Oops" });
    await team.guests.unsay(bo.id, bo.secret, mine.id);
    await team.guests.unsay(ada.id, ada.secret, root.id);
    expect(await texts(ada)).toContain("Oops");
    expect(await texts(ada)).toContain("Questions?");
    await team.guests.unsay(ada.id, ada.secret, mine.id);
    expect(await texts(ada)).not.toContain("Oops");
    await expect(team.guests.post(ada.id, ada.secret, " ")).rejects.toThrow();
  });

  it("have links that work once, and only until they're ended", async () => {
    const token = await team.guests.invite(james, shared, { name: "Cy", days: 1, seesAll: false });
    expect(JSON.stringify(await h.db.select().from(tables.guests))).not.toContain(token);
    expect(await team.guests.invitation(token)).toEqual({ name: "Cy", channel: "launch" });
    const cy = await team.guests.join(token);
    await expect(team.guests.join(token)).rejects.toThrow("used already");
    expect(await team.guests.invitation(token)).toBe(null);
    const no = (g: { id: string; secret: string }) => expect(team.guests.read(g.id, g.secret)).rejects.toMatchObject({ code: "not_found" });
    await no({ id: cy.id, secret: token });
    await no({ id: cy.id, secret: "" });
    const dee = await invite({ name: "Dee" });
    await no({ id: dee.id, secret: cy.secret });
    await expect(team.guests.where(cy.id, "x")).rejects.toThrow();

    const again = await team.guests.renew(maria, cy.id);
    await no(cy);
    const back = await team.guests.join(again);
    await team.guests.read(back.id, back.secret);
    await team.guests.remove(maria, cy.id);
    await no(back);

    await h.db.update(tables.guests).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(tables.guests.id, dee.id));
    await no(dee);
    expect((await team.guests.list(maria, shared)).some((g) => g.name === "Dee")).toBe(false);
    await team.guests.tidy();
    expect(await h.db.select().from(tables.guests).where(eq(tables.guests.id, dee.id))).toEqual([]);
  });

  it("are let in by editors who can see the channel", async () => {
    const input = { name: "X", days: 7, seesAll: false };
    await expect(team.guests.invite(lena, secretId, input)).rejects.toThrow();
    await expect(team.guests.invite(other, secretId, input)).rejects.toMatchObject({ code: "not_found" });
    await expect(team.guests.list(lena, shared)).rejects.toMatchObject({ code: "not_found" });
    const dm = await team.chat.openDm(james, [maria.user.id]);
    await expect(team.guests.invite(james, dm.id, input)).rejects.toThrow("only join a channel");
    await expect(team.guests.invite(james, shared, { ...input, days: 1000 })).rejects.toThrow("days");
    const g = await invite();
    await expect(team.guests.remove(lena, g.id)).rejects.toThrow();
    await expect(team.guests.renew(other, g.id)).rejects.toMatchObject({ code: "not_found" });
    expect((await team.guests.list(maria, shared)).find((x) => x.id === g.id)).toMatchObject({ name: "Ada", joined: true, invitedBy: "James Reyes", seesAll: false });
  });

  it("hear that their channel changed, and of nothing else", async () => {
    const bus = createLiveBus(h);
    const heard = vi.fn();
    const stop = await bus.watchChannel(maria.workspaceId, shared, heard);
    await team.chat.post(maria, secretId, "Elsewhere");
    await team.tasks.create(james, { title: "Elsewhere" });
    await team.chat.post(maria, shared, "Here");
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    expect(heard).toHaveBeenCalledWith();
    stop();
    await bus.close();
  });
});
