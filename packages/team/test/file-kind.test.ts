import { Readable } from "node:stream";
import { sniffType } from "@platform/storage";
import { describe, expect, it } from "vitest";
import { around, freeName, isFileSort, previewKind, readText } from "../src/file-kind";
import { isPreviewable, TRASH_DAYS } from "../src/model";
import { officeText, readOffice } from "../src/server/office";
import { unzip, zip, type ZipEntry } from "../src/server/zip";
import { daysLeft, trashCutoff } from "../src/trash-rules";

const bytes = (s: string) => new TextEncoder().encode(s);
const pack = async (parts: Record<string, string | Uint8Array | Readable | null>) => {
  const out: Uint8Array[] = [];
  const entries = Object.entries(parts).map(([path, v]): ZipEntry => ({ path, at: new Date("2026-05-04T10:20:30Z"), open: async () => (typeof v === "string" ? bytes(v) : v) }));
  for await (const b of zip(entries)) out.push(b);
  return new Uint8Array(Buffer.concat(out));
};

describe("how long the trash keeps things", () => {
  const now = new Date("2026-03-31T12:00:00Z");
  const ago = (days: number, ms = 0) => new Date(now.getTime() - days * 86_400_000 - ms);
  it("is 30 days to the moment", () => {
    expect(TRASH_DAYS).toBe(30);
    expect(trashCutoff(now)).toEqual(new Date("2026-03-01T12:00:00Z"));
    expect(ago(30) < trashCutoff(now)).toBe(false);
    expect(ago(30, 1) < trashCutoff(now)).toBe(true);
  });
  it("says how many whole days are left, and never fewer than none", () => {
    expect([ago(0), ago(0, 1), ago(29), ago(29, 1), ago(45)].map((d) => daysLeft(d, now))).toEqual([30, 29, 1, 0, 0]);
  });
});

describe("how a file is shown", () => {
  it("lets the browser show only images and PDFs, going by content", () => {
    expect(previewKind("image/png", "x.html")).toBe("image");
    expect(previewKind("application/pdf", "x.svg")).toBe("pdf");
    for (const body of ["<!doctype html><script>alert(1)</script>", '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', '<?xml version="1.0"?><svg/>'])
      for (const name of ["x.html", "x.svg", "x.png", "x.pdf", "x.xhtml"]) {
        const mime = sniffType(bytes(body)) ?? "application/octet-stream";
        expect(isPreviewable(mime)).toBe(false);
        expect(previewKind(mime, name)).toBe("text");
      }
    // Even if something was once stored as one of these.
    for (const mime of ["text/html", "image/svg+xml", "application/xhtml+xml"]) {
      expect(isPreviewable(mime)).toBe(false);
      expect(previewKind(mime, "x")).toBe("text");
    }
  });
  it("picks how words are laid out by name", () => {
    const kind = (name: string) => previewKind("application/octet-stream", name);
    expect(["a.MD", "a.csv", "a.tsv", "a.txt", "Makefile", "a.docx", "a.ods", "a.zip", "a.doc"].map(kind)).toEqual(["markdown", "table", "table", "text", "text", "office", "office", null, null]);
  });
  it("reads text only when it is some", () => {
    expect(readText(bytes("Grüße\n\tyou"))).toBe("Grüße\n\tyou");
    expect(readText(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0]))).toBe("hi");
    expect(readText(new Uint8Array([1, 2, 3, 0]))).toBeNull();
    expect(readText(new Uint8Array([0xc3, 0x28]))).toBeNull();
    // Cut in the middle of a letter.
    const half = bytes("né").slice(0, 2);
    expect([readText(half), readText(half, true)]).toEqual([null, "n"]);
  });
  it("quotes the place that matched", () => {
    expect(around("The quick\nbrown fox", "BROWN", 6)).toBe("…quick brown fox");
    expect(around("nothing", "x")).toBeNull();
  });
  it("only sorts in ways there are", () => {
    expect(["name", "owner", "toString", "", undefined].map(isFileSort)).toEqual([true, true, false, false, false]);
  });
});

describe("zips", () => {
  it("come out as they went in, without what was gone", async () => {
    const z = unzip(await pack({ "A/ü.txt": "hello", "big.txt": Readable.from([Buffer.from("x".repeat(70_000)), Buffer.from("y")]), gone: null, "empty.txt": "" }))!;
    expect(z.names).toEqual(["A/ü.txt", "big.txt", "empty.txt"]);
    expect(z.read("A/ü.txt")).toBe("hello");
    expect(z.read("big.txt")).toHaveLength(70_001);
    expect(z.read("empty.txt")).toBe("");
    expect(z.read("gone")).toBeNull();
  });
  it("fail instead of ending early when a file can't be read", async () => {
    const broken = new Readable({ read() { this.destroy(new Error("storage is down")); } });
    await expect(pack({ a: broken })).rejects.toThrow("storage is down");
  });
  it("that are broken, or unpack to far too much, aren't read", async () => {
    expect(unzip(bytes("not a zip at all, but long enough"))).toBeNull();
    const whole = await pack({ a: "hello" });
    expect(unzip(whole.slice(0, -30))).toBeNull();
    expect(unzip(await pack({ bomb: new Uint8Array(20_000_001) }))!.read("bomb")).toBeNull();
  });
  it("never give two files one name", () => {
    const taken = new Set<string>();
    expect(["a.txt", "A.txt", "a.txt", ".env", ".env"].map((n) => freeName(n, taken))).toEqual(["a.txt", "A (2).txt", "a (3).txt", ".env", ".env (2)"]);
  });
});

describe("a zip someone stops waiting for", () => {
  it("lets go of the file it was about to read", async () => {
    const from = Readable.from([Buffer.from("x")]);
    const z = zip([{ path: "a.txt", at: new Date(), open: async () => from }]);
    await z.next();
    await z.return(undefined);
    expect(from.destroyed).toBe(true);
  });
});

describe("Office files", () => {
  it("give a document's words", async () => {
    const doc = readOffice(await pack({ "word/document.xml": '<w:document><w:body><w:p><w:r><w:t>Fish &amp; </w:t></w:r><w:r><w:t>chips &lt;b&gt;</w:t></w:r></w:p><w:p><w:r><w:t>Two</w:t></w:r></w:p></w:body></w:document>' }))!;
    expect(doc.parts[0]!.lines).toEqual(["Fish & chips <b>", "Two"]);
    expect(officeText(doc.parts)).toContain("Fish & chips");
  });
  it("give a workbook's cells in their places", async () => {
    const book = readOffice(
      await pack({
        "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="Costs" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/sharedStrings.xml": "<sst><si><t>Rent</t></si></sst>",
        "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>12</v></c></row></sheetData></worksheet>',
      }),
    )!;
    expect(book).toEqual({ cut: false, parts: [expect.objectContaining({ title: "Costs", rows: [["Rent", "", "12"]] })] });
  });
  it("say when there's more, and stay small whatever is repeated in them", async () => {
    const long = readOffice(await pack({ "word/document.xml": "<w:p><w:t>x</w:t></w:p>".repeat(5001) }))!;
    expect([long.parts[0]!.lines!.length, long.cut]).toEqual([5000, true]);
    expect(readOffice(await pack({ "word/document.xml": "<w:p><w:t>x</w:t></w:p>".repeat(5000) }))!.cut).toBe(false);
    const row = `<row>${'<c t="s"><v>0</v></c>'.repeat(50)}</row>`;
    const bomb = readOffice(
      await pack({
        "xl/workbook.xml": '<sheets><sheet name="A" r:id="r1"/></sheets>',
        "xl/_rels/workbook.xml.rels": '<Relationship Id="r1" Target="worksheets/sheet1.xml"/>',
        "xl/sharedStrings.xml": `<si><t>${"y".repeat(1_000_000)}</t></si>`,
        "xl/worksheets/sheet1.xml": row.repeat(500),
      }),
    )!;
    expect(bomb.cut).toBe(true);
    expect(officeText(bomb.parts).length).toBeLessThan(2_100_000);
    const open = (cells: string) => `<office:spreadsheet><table:table table:name="A"><table:table-row>${cells}</table:table-row></table:table></office:spreadsheet>`;
    const cell = (text: string, n: number) => `<table:table-cell table:number-columns-repeated="${n}"><text:p>${text}</text:p></table:table-cell>`;
    expect(readOffice(await pack({ "content.xml": open(cell("a", 2) + cell("", 16_000)) }))!.cut).toBe(false);
    expect(readOffice(await pack({ "content.xml": open(cell("z".repeat(5000), 16_000)) }))).toMatchObject({ cut: true, parts: [{ rows: [Array(50).fill("z".repeat(1000))] }] });
  });
  it("aren't guessed at when they're something else", async () => {
    expect(readOffice(bytes("hello"))).toBeNull();
    expect(readOffice(await pack({ "x.txt": "hello" }))).toBeNull();
  });
});
