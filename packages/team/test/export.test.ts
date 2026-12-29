import { afterAll, describe, expect, it } from "vitest";
import type { Readable } from "node:stream";
import { setup } from "./helpers";

const h = await setup();
afterAll(() => h?.drop());

describe.skipIf(!h)("taking everything away", () => {
  const { team, maria, james, other } = h!;
  const all = async (who: typeof maria) => {
    const out = new Map<string, string>();
    const leftOut: string[] = [];
    for await (const e of team.exportAll(who, { tz: "UTC" }, (why) => leftOut.push(why))) {
      const body = await e.open();
      if (!body) continue;
      const parts: Uint8Array[] = body instanceof Uint8Array ? [body] : ((await (body as Readable).toArray()) as Uint8Array[]);
      out.set(e.path, Buffer.concat(parts).toString());
    }
    return { out, leftOut };
  };

  it("has what the person can see, and nothing else", async () => {
    await team.tasks.create(maria, { title: "=1+1 Order, chairs" });
    await team.notes.create(maria, { title: "Plan", text: "For all" });
    await team.notes.create(maria, { title: "plan", text: "For Maria only", isPrivate: true });
    const open = await team.chat.createChannel(maria, { name: "general" });
    await team.chat.post(maria, open.id, "hello all");
    const closed = await team.chat.createChannel(maria, { name: "leads", isPrivate: true });
    await team.chat.post(maria, closed.id, "a secret");
    await team.contacts.create(maria, { name: "Ada Lovelace" });
    await team.databases.create(maria, "Rooms");
    await team.events.create(maria, { title: "Lunch", startsAt: new Date("2027-01-05T12:00:00Z"), endsAt: new Date("2027-01-05T13:00:00Z"), tz: "UTC" } as never);
    await team.files.upload(maria, { name: "shared.txt", bytes: Buffer.from("for all") });
    await team.files.upload(maria, { name: "mine.txt", bytes: Buffer.from("just mine"), home: "private" });

    const hers = await all(maria);
    expect(hers.leftOut).toEqual([]);
    expect([...hers.out.keys()].sort()).toEqual(["Calendar.csv", "Chat/general.csv", "Chat/leads.csv", "Companies.csv", "Contacts.csv", "Contacts.vcf", "Databases/Rooms.csv", "Files/mine.txt", "Files/shared.txt", "Notes/Plan.md", "Notes/plan (2).md", "Tasks.csv"]);
    expect(hers.out.get("Tasks.csv")).toContain(`"'=1+1 Order, chairs"`);
    expect(hers.out.get("Chat/leads.csv")).toContain("a secret");
    expect(hers.out.get("Calendar.csv")).toContain("Lunch");

    const his = [...(await all(james)).out];
    expect(his.map(([p]) => p)).toEqual(expect.arrayContaining(["Notes/Plan.md", "Chat/general.csv", "Files/shared.txt"]));
    expect(his.map(([p]) => p).join()).not.toMatch(/leads|mine/);
    expect(his.map(([, t]) => t).join()).not.toMatch(/a secret|just mine|Maria only/);
    expect([...(await all(other)).out.values()].join()).not.toMatch(/Lunch|hello|Plan|Ada/);
    await expect(all(null as never)).rejects.toThrow("Sign in");
  });
});
