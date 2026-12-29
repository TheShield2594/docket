import { AccessDenied } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;
const bytes = (s: string) => new TextEncoder().encode(s);
const missing = { code: "not_found" };

describe.skipIf(!h)("files", () => {
  afterAll(() => h?.drop());
  const { team, billing, storage, maria, james, lena, other } = h ?? ({} as Setup);
  const names = async (s: typeof maria, q: Parameters<typeof team.files.list>[1] = {}) => {
    const l = await team.files.list(s, q);
    return [...l.folders.map((f) => `${f.name}/`), ...l.files.map((f) => f.name)];
  };
  const read = async (key: string) => {
    const parts: Buffer[] = [];
    for await (const p of (await storage.getObject(key))!.body) parts.push(p as Buffer);
    return Buffer.concat(parts).toString();
  };
  const counted = async () => (await billing.recordUsage("wsp_dev", "files", "storage_bytes", 0)).used;

  it("uploads, mentions in chat, and finds by search", async () => {
    const { file } = await team.files.upload(james, { name: "../../Budget 2027.csv", bytes: bytes("a,b") });
    expect(file).toMatchObject({ name: "Budget 2027.csv", mimeType: "application/octet-stream", size: 3 });
    const c = await team.chat.createChannel(maria, { name: "money" });
    await team.chat.post(maria, c.id, mentionToken({ label: file.name, kind: "file", id: file.id }));
    expect((await team.files.get(lena, file.id)).linked.map((l) => l.kind)).toEqual(["message"]);
    expect((await team.search(lena, "budget")).map((r) => [r.kind, r.href])).toContainEqual(["file", `/files/${file.id}`]);
    expect(await team.search(other, "budget")).toEqual([]);
    await expect(team.files.upload(lena, { name: "x", bytes: bytes("x") })).rejects.toThrow(AccessDenied);
    await expect(team.files.upload(maria, { name: "x", bytes: bytes("") })).rejects.toThrow("empty");
  });

  it("goes by content, not by name", async () => {
    const page = await team.files.upload(maria, { name: "photo.png", bytes: bytes("<script>alert(1)</script>") });
    expect(page.file.mimeType).toBe("application/octet-stream");
    const pdf = await team.files.upload(maria, { name: "x.html", bytes: bytes("%PDF-1.7") });
    expect(pdf.file.mimeType).toBe("application/pdf");
  });

  it("keeps private files, and files from private conversations, to those who may see them", async () => {
    const { file: own } = await team.files.upload(maria, { name: "quokka-own.txt", bytes: bytes("1"), home: "private" });
    const dm = await team.chat.openDm(maria, [lena.user.id]);
    const { file: sent } = await team.files.upload(maria, { name: "quokka-dm.txt", bytes: bytes("2"), home: dm.id });
    await expect(team.files.upload(james, { name: "x", bytes: bytes("x"), home: dm.id })).rejects.toMatchObject(missing);
    const task = await team.tasks.create(maria, { title: "Look", body: [own, sent].map((f) => mentionToken({ label: "f", kind: "file", id: f.id })).join(" ") });

    expect((await team.search(maria, "quokka")).length).toBe(2);
    expect((await team.search(lena, "quokka")).map((r) => r.title)).toEqual(["quokka-dm.txt"]);
    expect(await team.search(james, "quokka")).toEqual([]);
    expect((await team.tasks.get(james, task.id)).linked).toEqual([]);
    expect((await team.tasks.get(lena, task.id)).linked.map((l) => l.title)).toEqual(["quokka-dm.txt"]);
    expect(await names(james, { q: "quokka" })).toEqual([]);
    expect(await names(james, { space: "chats" })).toEqual([]);
    expect(await names(lena, { space: "chats" })).toEqual(["quokka-dm.txt"]);
    for (const f of [own, sent]) {
      await expect(team.files.get(james, f.id)).rejects.toMatchObject(missing);
      await expect(team.files.content(james, f.id)).rejects.toMatchObject(missing);
      await expect(team.files.rename(james, f.id, "x")).rejects.toMatchObject(missing);
      await expect(team.files.addVersion(james, f.id, bytes("x"))).rejects.toMatchObject(missing);
      await expect(team.files.restore(james, f.id, 1)).rejects.toMatchObject(missing);
      await expect(team.files.move(james, f.id, {})).rejects.toMatchObject(missing);
      await expect(team.files.remove(james, f.id)).rejects.toMatchObject(missing);
    }
    // In a public channel, everyone can read it.
    const open = await team.chat.createChannel(maria, { name: "open" });
    expect((await team.files.upload(maria, { name: "o", bytes: bytes("o"), home: open.id })).file.channelId).toBeNull();
  });

  it("keeps earlier versions, and counts them all as storage", async () => {
    const before = await counted();
    const { file } = await team.files.upload(maria, { name: "plan.txt", bytes: bytes("one") });
    await Promise.all([team.files.addVersion(james, file.id, bytes("two!")), team.files.addVersion(maria, file.id, bytes("two!"))]);
    await team.files.restore(james, file.id, 1);
    const { versions, file: now } = await team.files.get(lena, file.id);
    expect(versions.map((v) => [v.number, v.size])).toEqual([[4, 3], [3, 4], [2, 4], [1, 3]]);
    expect(now).toMatchObject({ version: 4, size: 3, updatedBy: james.user.id });
    expect(await read((await team.files.content(lena, file.id)).storageKey)).toBe("one");
    expect(await read((await team.files.content(lena, file.id, 2)).storageKey)).toBe("two!");
    expect(await counted()).toBe(before + 14);
    expect(await team.files.used(maria)).toBe(await counted());
    await expect(team.files.remove(james, file.id)).rejects.toThrow(AccessDenied);
    await team.files.remove(maria, file.id);
    // In the trash it's still stored, so it still counts.
    expect(await counted()).toBe(before + 14);
    await team.files.erase(maria, file.id);
    expect(await counted()).toBe(before);
    expect(await storage.getObject(versions[0]!.storageKey)).toBeNull();
  });

  it("takes a note's files with it when it's made private", async () => {
    const note = await team.notes.create(maria, { title: "Pay review" });
    const add = (who: typeof maria, name: string) => team.files.upload(who, { name, bytes: bytes(name), noteId: note.id }).then((r) => r.file.id);
    const [own, theirs, moved] = [await add(maria, "own"), await add(james, "theirs"), await add(james, "moved")];
    await team.files.move(james, moved, { home: "shared" });
    await team.files.get(lena, own);
    await team.notes.setPrivate(maria, note.id, true);
    const later = await add(maria, "later");
    for (const id of [own, theirs, later]) {
      await expect(team.files.content(james, id)).rejects.toMatchObject(missing);
      await team.files.content(maria, id);
    }
    await team.files.content(lena, moved);
    await expect(add(james, "sneaky")).rejects.toMatchObject(missing);
    await team.notes.setPrivate(maria, note.id, false);
    await expect(team.files.content(james, own)).rejects.toMatchObject(missing);
  });

  it("finishes a deletion later if storage fails, and counts it once", async () => {
    const before = await counted();
    const { file } = await team.files.upload(maria, { name: "stuck.txt", bytes: bytes("12345") });
    const { storageKey } = await team.files.content(maria, file.id);
    const real = storage.deleteObject;
    storage.deleteObject = () => Promise.reject(new Error("storage is down"));
    await team.files.remove(maria, file.id);
    await team.files.erase(maria, file.id);
    await expect(team.files.get(maria, file.id)).rejects.toMatchObject(missing);
    expect(await counted()).toBe(before + 5);
    storage.deleteObject = real;
    await Promise.all([team.files.tidy(), team.files.tidy()]);
    expect(await storage.getObject(storageKey)).toBeNull();
    expect(await counted()).toBe(before);
    // And an upload that storage refuses leaves nothing behind.
    const put = storage.putObject;
    storage.putObject = () => Promise.reject(new Error("storage is full"));
    await expect(team.files.upload(maria, { name: "x", bytes: bytes("x") })).rejects.toThrow("full");
    storage.putObject = put;
    expect(await counted()).toBe(before);
  });

  it("puts files in folders, and passes on who sees them", async () => {
    const a = await team.files.createFolder(maria, { name: "A" });
    const b = await team.files.createFolder(maria, { name: "B", parentId: a.id });
    const { file } = await team.files.upload(maria, { name: "deep.txt", bytes: bytes("d"), folderId: b.id });
    expect(await names(james, { folderId: a.id })).toEqual(["B/"]);
    expect((await team.files.list(james, { folderId: b.id })).path.map((f) => f.name)).toEqual(["A", "B"]);
    await expect(team.files.moveFolder(maria, a.id, { folderId: b.id })).rejects.toThrow("inside itself");

    const mine = await team.files.createFolder(maria, { name: "Mine", isPrivate: true });
    await team.files.moveFolder(maria, a.id, { folderId: mine.id });
    await expect(team.files.get(james, file.id)).rejects.toMatchObject(missing);
    await expect(team.files.list(james, { folderId: b.id })).rejects.toMatchObject(missing);
    await expect(team.files.upload(james, { name: "x", bytes: bytes("x"), folderId: b.id })).rejects.toMatchObject(missing);
    expect((await team.files.places(james)).map((p) => p.label)).toEqual([]);
    await team.files.moveFolder(maria, a.id, { home: "shared" });
    expect((await team.files.get(james, file.id)).file.ownerId).toBeNull();

    // James's file in it: Maria can't hide it, and James can't delete her folder.
    const { file: his } = await team.files.upload(james, { name: "his.txt", bytes: bytes("h"), folderId: b.id });
    await expect(team.files.moveFolder(maria, a.id, { home: "private" })).rejects.toThrow("Only the person who added");
    await expect(team.files.move(maria, his.id, { home: "private" })).rejects.toThrow("Only the person who added");
    await expect(team.files.removeFolder(james, a.id)).rejects.toThrow(AccessDenied);
    await team.files.removeFolder(maria, a.id);
    await expect(team.files.get(james, his.id)).rejects.toMatchObject(missing);
  });

  it("moves a file and its folder at once without a deadlock", async () => {
    const [a, b] = await Promise.all(["A", "B"].map((name) => team.files.createFolder(maria, { name })));
    const { file } = await team.files.upload(maria, { name: "busy.txt", bytes: bytes("x"), folderId: a!.id });
    for (let i = 0; i < 15; i++) await Promise.all([team.files.move(maria, file.id, { folderId: a!.id }), team.files.moveFolder(maria, a!.id, i % 2 ? { home: "shared" } : { folderId: b!.id })]);
  });

  it("never loops folders moved into each other at once", async () => {
    const [x, y] = [await team.files.createFolder(maria, { name: "X" }), await team.files.createFolder(maria, { name: "Y" })];
    const r = await Promise.allSettled([team.files.moveFolder(maria, x.id, { folderId: y.id }), team.files.moveFolder(maria, y.id, { folderId: x.id })]);
    expect(r.map((p) => p.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("saves a mail attachment, privately from a personal mailbox", async () => {
    const box = await team.mail.addMailbox(maria, { name: "M", address: "m@example.test", shared: false });
    await team.mail.compose(maria, { mailboxId: box, to: "m@example.test", subject: "Papers", text: "x" });
    const [t] = await team.mail.threads(maria, { view: "sent" });
    await storage.putObject("team/wsp_dev/att_1", bytes("1,2"), { mimeType: "text/csv", size: 3 });
    await h.pool.query("insert into team_mail_attachments (id, message_id, name, mime_type, size, storage_key) select 'att_1', id, 'a.csv', 'text/csv', 3, 'team/wsp_dev/att_1' from team_mail_messages where thread_id = $1", [t!.id]);
    const f = await team.files.saveAttachment(maria, "att_1");
    expect(f).toMatchObject({ name: "a.csv", ownerId: maria.user.id });
    expect((await team.files.get(maria, f.id)).linked.map((l) => l.title)).toEqual(["Papers"]);
    await expect(team.files.saveAttachment(james, "att_1")).rejects.toMatchObject(missing);
  });
});
