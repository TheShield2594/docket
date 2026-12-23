import { describe, expect, it } from "vitest";
import { csvText, parseCsv, toCsv } from "../src/index";

describe("CSV", () => {
  it("comes back as it went out", () => {
    const rows = [["Name", "Notes"], ["=1+1", 'say "hi", then\r\nleave'], ["-5", "@home"], ["é🎉", " spaced "], ["+44 20", "\tx"], ["", "x"], ["'=1", "''-5"], ["'quoted'", "a\tb"]];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
  it("isn't fooled by other separators in a heading", () => {
    const rows = [["Name", "a;b;c;d"], ["x", "1"]];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
  it("never writes a formula", () => {
    for (const bad of ["=HYPERLINK(1)", "+cmd|' /C calc'!A0", "-1+1", "@SUM(1)", "\t=1", "\r=1"]) expect(toCsv([[bad]]).replace(/^\ufeff"?/, "")[0]).toBe("'");
  });
  it("reads what spreadsheets write", () => {
    expect(parseCsv('a;"b,c";d\n1;"2\n3";4')).toEqual([["a", "b,c", "d"], ["1", "2\n3", "4"]]);
    expect(parseCsv("a\tb\r\n\r\n1\t2\r\n,\n")).toEqual([["a", "b"], ["1", "2"], [","]]);
    expect(parseCsv("a,b\n1,")).toEqual([["a", "b"], ["1", ""]]);
    expect(parseCsv('a,"b')).toBeNull();
    expect(parseCsv("")).toEqual([]);
    expect(csvText(Uint8Array.from([0x63, 0x61, 0x66, 0xe9]))).toBe("café");
    expect(csvText(new Uint8Array(Buffer.from("\ufeffcafé", "utf16le")))).toBe("café");
  });
});
