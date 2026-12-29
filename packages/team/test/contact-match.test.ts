import { describe, expect, it } from "vitest";
import { createMatcher, findPairs, LIKELY, oneTypo, phoneKey, scoreMatch } from "../src/contact-match";

const who = (name: string, o: { emails?: string[]; phones?: string[]; company?: string } = {}) => ({ name, emails: [], phones: [], company: "", ...o });
const score = (a: Parameters<typeof who>, b: Parameters<typeof who>) => scoreMatch(who(...a), who(...b)).score;

describe("finding duplicates", () => {
  it("is certain about a shared address, whatever else differs", () => {
    expect(scoreMatch(who("Ada", { emails: ["ada@acme.test", "a@b.test"] }), who("Someone else", { emails: ["A@B.test"] }))).toEqual({ score: 1, why: ["the same email address"] });
  });
  it("tells likely from unlikely", () => {
    const likely: [Parameters<typeof who>, Parameters<typeof who>][] = [
      [["Ada Lovelace"], ["ada  LOVELACE"]],
      [["Lovelace, Ada"], ["Ada Lovelace"]],
      [["Dr. Zoë O'Neil"], ["Zoe ONeil"]],
      [["Ada Lovelace", { company: "Acme Ltd" }], ["A. Lovelace", { company: "ACME" }]],
      [["Ada Lovelace", { phones: ["+44 20 7946 0958"] }], ["Ada Lovelaec", { phones: ["(020) 7946 0958"] }]],
      [["Ada Lovelace", { phones: ["020 7946 0958"], company: "One" }], ["Ada Lovelace", { phones: ["020 7946 0958"], company: "Two" }]],
    ];
    for (const [a, b] of likely) expect(score(a, b), `${a[0]} / ${b[0]}`).toBeGreaterThanOrEqual(LIKELY);
    const unlikely: typeof likely = [
      [["Ada Lovelace"], ["Bo Lovelace"]],
      [["Ada Lovelace"], ["Ada Byron"]],
      [["Ada Lovelace"], ["A. Lovelace"]],
      [["Ada Lovelace", { company: "One" }], ["Ada Lovelace", { company: "Two" }]],
      // An office's number.
      [["Ada Lovelace", { phones: ["020 7946 0958"], company: "Acme" }], ["Bo Smith", { phones: ["020 7946 0958"], company: "Acme" }]],
      [["", {}], ["", {}]],
      [["李小龙"], ["王小明"]],
    ];
    for (const [a, b] of unlikely) expect(score(a, b), `${a[0]} / ${b[0]}`).toBeLessThan(LIKELY);
  });
  it("puts surer ones first and gives the same either way round", () => {
    const a = who("Ada Lovelace", { phones: ["02079460958"] });
    expect(score(["Ada Lovelace", { phones: ["02079460958"] }], ["Ada Lovelace"])).toBeLessThan(scoreMatch(a, { ...a }).score);
    const b = who("A Lovelace", { company: "Acme" });
    expect(scoreMatch(a, b)).toEqual(scoreMatch(b, a));
  });
  it("finds the same pairs as comparing everyone with everyone", () => {
    const people = [who("Ada Lovelace"), who("Bo Smith", { emails: ["x@y.test"] }), who("Lovelace Ada"), who("Robert Smith", { emails: ["x@y.test"] }), who("Cy Young", { company: "A" }), who("Cyrus Young", { company: "A" }), who("Dee Dee")];
    const every = people.flatMap((a, i) => people.slice(i + 1).filter((b) => scoreMatch(a, b).score >= LIKELY).map((b) => [a.name, b.name].join()));
    const pairs = findPairs(people);
    expect(pairs.map((p) => [p.a.name, p.b.name].join()).sort()).toEqual(every.sort());
    expect(pairs).toHaveLength(3);
    expect(pairs[0]!.score).toBe(1);
  });
  it("doesn't match someone with themselves, and sees people added later", () => {
    const a = who("Ada Lovelace");
    const m = createMatcher([a]);
    expect(m.find(a)).toEqual([]);
    m.add(who("Bo Smith"));
    expect(m.find(who("bo smith")).map((x) => x.with.name)).toEqual(["Bo Smith"]);
  });
  it("finds typos in the first letter whichever way round names are", () => {
    const phones = ["020 7946 0958"];
    for (const [a, b] of [["Ada Lovelace", "Xovelace Ada"], ["Jane Lovelace", "Ajne Lovelace"], ["Jane Lovelace", "Lovelace Ane"], ["Ada Lovelace", "Oada Lovelace"]] as const) {
      const [x, y] = [who(a, { phones, company: "Acme" }), who(b, { company: "Acme" })];
      expect(createMatcher([x]).find(y, 0.5), `${a} / ${b}`).toHaveLength(1);
      expect(createMatcher([y]).find(x, 0.5), `${b} / ${a}`).toHaveLength(1);
    }
    expect(score(["Bo Wynn"], ["Bob Wynn"])).toBe(score(["Bob Wynn"], ["Bo Wynn"]));
  });
  it("gives only so many when everyone has one name", () => {
    expect(findPairs(Array.from({ length: 1500 }, () => who("Ada Lovelace")), 50)).toHaveLength(50);
  });
  it("copes with thousands of people", () => {
    const people = Array.from({ length: 5000 }, (_, i) => who(`Name${i % 700} Family${i}`, { emails: [`p${i}@x.test`] }));
    expect(findPairs([...people, who("Someone New", { emails: ["p77@x.test"] })])).toHaveLength(1);
  });
  it("reads phone numbers and typos", () => {
    expect(phoneKey("+1 (555) 010-9999 x12")).toBe("550109999");
    expect(phoneKey("12345")).toBeNull();
    expect([oneTypo("abc", "abd"), oneTypo("abc", "ab"), oneTypo("ab", "xab"), oneTypo("abcd", "acbd"), oneTypo("abc", "cba"), oneTypo("abc", "abcde")]).toEqual([true, true, true, true, false, false]);
  });
});
