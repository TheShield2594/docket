import { AccessDenied } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import { TRASH_DAYS } from "../src/model";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;
const bytes = (s: string) => new TextEncoder().encode(s);
const missing = { code: "not_found" };
const later = () => new Date(Date.now() + (TRASH_DAYS + 1) * 86_400_000);

describe.skipIf(!h)("files: the trash, finding and doing several at once", () => {
  afterAll(() => h?.drop());
  const { team, billing, storage, maria, james, lena, other } = h ?? ({} as Setup);
  type Who = typeof maria;
  const add = async (who: Who, name: string, more: Partial<Parameters<typeof team.files.upload>[1]> = {}) => (await team.files.upload(who, { name, bytes: bytes(name), ...more })).file;
  const names = async (s: Who, q: Parameters<typeof team.files.list>[1] = {}) => {
    const l = await team.files.list(s, q);
    return [...l.folders.map((f) => `${f.name}/`), ...l.files.map((f) => f.name)];
  };
  const trash = async (s: Who) => (await team.trash.list(s)).filter((t) => t.kind === "file" || t.kind === "folder").map((t) => [t.title, t.along]);
  const counted = async () => (await billing.recordUsage("wsp_dev", "files", "storage_bytes", 0)).used;
  const readAll = async () => {
    while (await team.files.index()) {}
  };

  it("keeps a deleted file with its versions for 30 days, then nothing of it", async () => {
    const before = await counted();
    // Counting what is there gives the same, while files wait to be removed too.
    const recounts = async () => {
      const now = await counted();
      await team.files.recount();
      expect(await counted()).toBe(now);
    };
    const f = await add(maria, "minutes.txt");
    await team.files.addVersion(maria, f.id, bytes("second"));
    const { versions } = await team.files.get(maria, f.id);
    await recounts();
    await team.files.remove(maria, f.id);
    await recounts();
    for (const who of [maria, james]) {
      await expect(team.files.get(who, f.id)).rejects.toMatchObject(missing);
      await expect(team.files.content(who, f.id, 1)).rejects.toMatchObject(missing);
      await expect(team.files.addVersion(who, f.id, bytes("x"))).rejects.toMatchObject(missing);
    }
    expect(await names(maria, { q: "minutes" })).toEqual([]);
    expect(await team.search(maria, "minutes")).toEqual([]);
    expect(await trash(maria)).toEqual([["minutes.txt", 0]]);
    expect(await trash(james)).toEqual([]);
    expect(await trash(other)).toEqual([]);
    await expect(team.trash.putBack(james, "file", f.id)).rejects.toThrow(AccessDenied);
    await expect(team.trash.erase(other, "file", f.id)).rejects.toMatchObject(missing);
    await team.trash.tidy(new Date(Date.now() + (TRASH_DAYS - 1) * 86_400_000));
    await team.trash.putBack(maria, "file", f.id);
    expect((await team.files.get(james, f.id)).versions).toHaveLength(2);

    await team.files.remove(maria, f.id);
    await team.trash.tidy(later());
    expect(await trash(maria)).toEqual([]);
    expect(await counted()).toBe(before);
    for (const v of versions) expect(await storage.getObject(v.storageKey)).toBeNull();
    expect((await h.pool.query("select 1 from team_file_versions where file_id = $1", [f.id])).rowCount).toBe(0);
  });

  it("puts a folder back with what went with it, and not what was deleted before", async () => {
    const top = await team.files.createFolder(maria, { name: "Top" });
    const sub = await team.files.createFolder(maria, { name: "Sub", parentId: top.id });
    const early = await add(maria, "early.txt", { folderId: sub.id });
    const deep = await add(maria, "deep.txt", { folderId: sub.id });
    await team.files.remove(maria, early.id);
    await team.files.removeFolder(maria, top.id);
    expect(await names(james, { q: "deep" })).toEqual([]);
    expect((await trash(maria)).sort()).toEqual([["Top", 2], ["early.txt", 0]]);
    await expect(team.trash.putBack(maria, "file", deep.id)).rejects.toMatchObject(missing);
    // Its folder is in the trash, so it goes to the top.
    await team.trash.putBack(maria, "file", early.id);
    expect((await team.files.get(maria, early.id)).file.folderId).toBeNull();
    await team.trash.putBack(maria, "folder", top.id);
    expect(await names(james, { folderId: sub.id })).toEqual(["deep.txt"]);
    await team.files.removeFolder(maria, top.id);
    await team.trash.erase(maria, "folder", top.id);
    expect(await trash(maria)).toEqual([]);
    await expect(team.files.get(maria, deep.id)).rejects.toMatchObject(missing);
    await team.files.get(maria, early.id);
  });

  it("shows nobody else's private files in the trash, not even to an admin", async () => {
    const own = await add(james, "diary.txt", { home: "private" });
    const dm = await team.chat.openDm(james, [lena.user.id]);
    const sent = await add(james, "between-us.txt", { home: dm.id });
    for (const f of [own, sent]) await team.files.remove(james, f.id);
    expect(await trash(maria)).toEqual([]);
    await expect(trash(lena)).rejects.toThrow(AccessDenied);
    expect((await trash(james)).map((t) => t[0]).sort()).toEqual(["between-us.txt", "diary.txt"]);
    await expect(team.trash.putBack(maria, "file", own.id)).rejects.toMatchObject(missing);
    await team.trash.putBack(james, "file", sent.id);
    await expect(team.files.get(maria, sent.id)).rejects.toMatchObject(missing);
    await team.files.get(lena, sent.id);
  });

  it("puts something back at the top when its folder has become other people's to see", async () => {
    const box = await team.files.createFolder(maria, { name: "Box", isPrivate: true });
    const f = await add(maria, "secret.txt", { folderId: box.id });
    await team.files.remove(maria, f.id);
    await team.files.moveFolder(maria, box.id, { home: "shared" });
    await team.trash.putBack(maria, "file", f.id);
    expect((await team.files.get(maria, f.id)).file).toMatchObject({ folderId: null, ownerId: maria.user.id });
    await expect(team.files.get(james, f.id)).rejects.toMatchObject(missing);
  });

  it("finds what files say, only for those who can open them", async () => {
    const own = await add(maria, "a.txt", { bytes: bytes("The platypus budget"), home: "private" });
    const dm = await team.chat.openDm(maria, [lena.user.id]);
    await add(maria, "b.md", { bytes: bytes("# Platypus\nfor two"), home: dm.id });
    const open = await add(maria, "c.txt", { bytes: bytes("a platypus for all") });
    expect(await names(maria, { q: "platypus" })).toEqual([]);
    await readAll();
    expect(await names(maria, { q: "platypus" })).toEqual(["a.txt", "b.md", "c.txt"]);
    expect(await names(lena, { q: "platypus" })).toEqual(["b.md", "c.txt"]);
    expect(await names(james, { q: "platypus" })).toEqual(["c.txt"]);
    expect(await names(other, { q: "platypus" })).toEqual([]);
    expect((await team.search(james, "platypus")).map((r) => r.title)).toEqual(["c.txt"]);
    expect(await team.search(other, "platypus")).toEqual([]);
    expect((await team.files.list(james, { q: "platypus" })).files[0]!.says).toBe("a platypus for all");
    // Only the newest version counts, and nothing in the trash.
    await team.files.addVersion(maria, open.id, bytes("an echidna"));
    await readAll();
    expect(await names(james, { q: "platypus" })).toEqual([]);
    expect(await names(james, { q: "echidna" })).toEqual(["c.txt"]);
    await team.files.remove(maria, open.id);
    expect(await names(james, { q: "echidna" })).toEqual([]);
    await expect(team.files.shown(james, own.id)).rejects.toMatchObject(missing);
  });

  it("shows files as words", async () => {
    const page = await add(maria, "page.html", { bytes: bytes("<script>alert(1)</script>") });
    expect(await team.files.shown(lena, page.id)).toEqual({ kind: "text", text: "<script>alert(1)</script>", cut: false });
    const table = await add(maria, "t.csv", { bytes: bytes('a,b\n"1,5",2\n') });
    expect(await team.files.shown(lena, table.id)).toEqual({ kind: "table", rows: [["a", "b"], ["1,5", "2"]], cut: false });
    const odd = await add(maria, "odd.bin", { bytes: new Uint8Array([1, 0, 2]) });
    expect(await team.files.shown(lena, odd.id)).toBeNull();
  });

  it("keeps each person's recent and starred files to them, and to what they can still see", async () => {
    const [a, b] = [await add(maria, "one.txt"), await add(maria, "two.txt")];
    await team.files.open(lena, a.id);
    await team.files.open(lena, b.id);
    await team.files.open(lena, a.id);
    const own = await add(maria, "mine.txt", { home: "private" });
    await team.files.open(lena, own.id);
    expect(await names(lena, { show: "recent" })).toEqual(["one.txt", "two.txt"]);
    expect((await names(maria, { show: "recent" }))[0]).toBe("mine.txt");
    const box = await team.files.createFolder(maria, { name: "Starry" });
    await team.favourites.set(lena, { kind: "file", id: a.id }, true);
    await team.favourites.set(lena, { kind: "folder", id: box.id }, true);
    expect(await names(lena, { show: "starred" })).toEqual(["Starry/", "one.txt"]);
    expect(await names(maria, { show: "starred" })).toEqual([]);
    await team.files.moveFolder(maria, box.id, { home: "private" });
    await team.files.move(maria, a.id, { home: "private" });
    expect(await names(lena, { show: "starred" })).toEqual([]);
    expect(await names(lena, { show: "recent" })).toEqual(["two.txt"]);
    expect((await team.favourites.list(lena)).filter((f) => f.kind === "file" || f.kind === "folder")).toEqual([]);
  });

  it("sorts", async () => {
    const { id: folderId } = await team.files.createFolder(maria, { name: "Sorting" });
    await add(maria, "b.txt", { folderId, bytes: bytes("333") });
    await add(james, "a.pdf", { folderId, bytes: bytes("1") });
    await add(maria, "C.csv", { folderId, bytes: bytes("22") });
    const by = (sort: "name" | "updated" | "size" | "type" | "owner", desc = false) => names(lena, { folderId, sort, desc });
    expect(await by("name")).toEqual(["a.pdf", "b.txt", "C.csv"]);
    expect(await by("name", true)).toEqual(["C.csv", "b.txt", "a.pdf"]);
    expect(await by("updated")).toEqual(["b.txt", "a.pdf", "C.csv"]);
    expect(await by("size")).toEqual(["a.pdf", "C.csv", "b.txt"]);
    expect(await by("type")).toEqual(["C.csv", "a.pdf", "b.txt"]);
    expect(await by("owner")).toEqual(["a.pdf", "b.txt", "C.csv"]);
  });

  it("does what it can to several, and says what it couldn't", async () => {
    const [mine, theirs] = [await add(james, "mine-too.txt"), await add(maria, "marias.txt")];
    const hidden = await add(maria, "hidden.txt", { home: "private" });
    const box = await team.files.createFolder(james, { name: "Bulk" });
    const items = [mine, theirs, hidden].map((f) => ({ kind: "file" as const, id: f.id }));
    const moved = await team.files.several(james, [...items, items[0]!, { kind: "folder", id: box.id }], { to: { folderId: box.id } });
    expect(moved.done).toBe(2);
    expect(moved.failed.map((f) => [f.kind, f.name])).toEqual([["file", "Something"], ["folder", "Bulk"]]);
    expect(await names(lena, { folderId: box.id })).toEqual(["marias.txt", "mine-too.txt"]);

    const { entries, failed } = await team.files.gather(lena, [{ kind: "folder", id: box.id }, items[0]!, items[2]!]);
    expect(entries.map((e) => e.path)).toEqual(["Bulk/marias.txt", "Bulk/mine-too.txt"]);
    expect(failed).toEqual([expect.objectContaining({ id: hidden.id, name: "Something" })]);

    const gone = await team.files.several(james, items, "remove");
    expect(gone.done).toBe(1);
    expect(gone.failed.map((f) => f.name)).toEqual(["marias.txt", "Something"]);
    await team.files.get(maria, theirs.id);
    await expect(team.files.several(lena, items, "remove")).rejects.toThrow(AccessDenied);
  });

  it("tries a file again when storage was away, and gives up on one that can't be read", async () => {
    await readAll();
    const f = await add(maria, "zebra.txt");
    const real = storage.getObject;
    const found = async () => (await names(maria, { q: "zebra crossing" })).length;
    await team.files.addVersion(maria, f.id, bytes("a zebra crossing"));
    storage.getObject = async () => Promise.reject(new Error("away"));
    await team.files.index();
    storage.getObject = real;
    await team.files.index();
    expect(await found()).toBe(1);
    await team.files.addVersion(maria, f.id, bytes("another"));
    storage.getObject = async () => Promise.reject(new Error("away"));
    const tried = [];
    for (let i = 0; i < 6; i++) tried.push(await team.files.index());
    storage.getObject = real;
    expect(tried).toEqual([1, 1, 1, 1, 1, 0]);
  });

  it("empties the trash however much is in it", async () => {
    const f = await add(maria, "many.txt");
    await h.pool.query("insert into team_file_versions select (jsonb_populate_record(v, jsonb_build_object('id', 'fv_' || i, 'number', i + 1, 'storage_key', 'gone/' || i))).* from team_file_versions v, generate_series(1, 1200) i where v.file_id = $1", [f.id]);
    await h.pool.query("insert into team_files select (jsonb_populate_record(f, jsonb_build_object('id', 'fil_many' || i))).* from team_files f, generate_series(1, 1100) i where f.id = $1", [f.id]);
    await h.pool.query("update team_files set deleted_at = now() where name = 'many.txt'");
    await team.files.sweep(later());
    expect((await h.pool.query("select 1 from team_files where name = 'many.txt'")).rowCount).toBe(0);
  });
});
