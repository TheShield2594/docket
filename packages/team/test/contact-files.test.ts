import { parseCsv } from "@platform/core";
import { describe, expect, it } from "vitest";
import { contactsFromTable, contactsFromVCards, contactsToCsv, contactsToVCards, type OutContact } from "../src/contact-files";
import type { CrmField } from "../src/crm";

const ok = <T extends object>(r: T): Extract<T, { people: unknown }> => {
  if (!("people" in r)) throw new Error(JSON.stringify(r));
  return r as Extract<T, { people: unknown }>;
};
const fields: CrmField[] = [{ id: "fld_1", name: "Role", type: "text", options: [] }, { id: "fld_2", name: "Budget", type: "number", options: [] }];
const ada: OutContact = { name: "Ada Lovelace", emails: ["ada@acme.test", "ada@home.test"], phones: ["+44 20 7946 0958", "123 456"], company: "Acme; Sons, Ltd", role: "Engineer", website: "https://ada.test/", links: ["https://social.test/@ada"], tags: ["VIP", "Speaker"], about: "First line\nSecond, with \\ and ;", stage: "active", custom: { fld_2: 12.5 } };

describe("contacts in CSV", () => {
  it("come back as they went out", () => {
    const { people, ignored } = ok(contactsFromTable(parseCsv(contactsToCsv([ada], [fields[1]!]))!, [fields[1]!]));
    expect(ignored).toEqual([]);
    expect(people).toEqual([{ ...ada, row: 2, custom: { fld_2: "12.5" } }]);
  });
  it("read what Google and Outlook export", () => {
    const google = 'First Name,Last Name,Organization Name,Organization Title,Labels,E-mail 1 - Label,E-mail 1 - Value,E-mail 2 - Value,Phone 1 - Value\nAda,Lovelace,Acme,Engineer,* myContacts ::: Friends,Work,Ada@Acme.test ::: a@b.test,ada@home.test,"+44 20, 7946"';
    const g = ok(contactsFromTable(parseCsv(google)!));
    expect(g.people[0]).toMatchObject({ name: "Ada Lovelace", company: "Acme", role: "Engineer", tags: ["Friends"], emails: ["ada@acme.test", "a@b.test", "ada@home.test"], phones: ["+44 20, 7946"] });
    expect(g.ignored).toEqual(["E-mail 1 - Label"]);
    const outlook = "First Name,Middle Name,Last Name,Company,Job Title,E-mail Address,E-mail 2 Address,Mobile Phone,Business Phone,Notes,Web Page\nBo,B.,Smith,City,Clerk,bo@city.test,,111 2222,333 4444,Hello,city.test";
    expect(ok(contactsFromTable(parseCsv(outlook)!)).people[0]).toMatchObject({ name: "Bo B. Smith", role: "Clerk", emails: ["bo@city.test"], phones: ["111 2222", "333 4444"], about: "Hello", website: "city.test" });
  });
  it("keeps values with separators in them, and fields called the same as our columns", () => {
    const odd: OutContact = { ...ada, tags: ["a;b", "C:\\x", "x:::y"], links: ["https://x.test/a,b;c"], custom: { fld_1: "own" } };
    const { people } = ok(contactsFromTable(parseCsv(contactsToCsv([odd], fields))!, fields));
    expect(people).toEqual([{ ...odd, row: 2, custom: { fld_1: "own" } }]);
    expect(ok(contactsFromTable([["Name", "Links"], ["Ada", "https://x.test/A, https://x.test/a, HTTPS://X.test/a"]])).people[0]!.links).toEqual(["https://x.test/A", "https://x.test/a"]);
  });
  it("puts a column in the team's own field before one of ours", () => {
    expect(ok(contactsFromTable([["Name", "role", "Title"], ["Ada", "own", "ours"]], fields)).people[0]).toMatchObject({ role: "ours", custom: { fld_1: "own" } });
  });
  it("keeps rows with nothing in them countable, and says when it can't be read", () => {
    const { people } = ok(contactsFromTable([["Email", "Stage"], ["ada@x.test", "in conversation"], ["", "nonsense"]]));
    expect(people.map((p) => [p.row, p.name, p.stage])).toEqual([[2, "ada@x.test", "talking"], [3, "", undefined]]);
    expect(contactsFromTable([["Colour"], ["red"]])).toHaveProperty("problem");
    expect(contactsFromTable([])).toHaveProperty("problem");
  });
});

describe("contacts in vCards", () => {
  it("come back as they went out", () => {
    const text = contactsToVCards([ada, { ...ada, name: "🎉".repeat(60), emails: [], custom: {} }]);
    expect(text.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    const { people } = ok(contactsFromVCards(text));
    const { stage: _, custom: __, ...rest } = ada;
    expect(people[0]).toEqual({ ...rest, row: 1, custom: {} });
    expect(people[1]!.name).toBe("🎉".repeat(60));
  });
  it("read a line of nothing but parameters quickly", () => {
    const began = performance.now();
    contactsFromVCards(`BEGIN:VCARD\nTEL${';A="b;c:d"'.repeat(100_000)}:1\nFN:Ada\nEND:VCARD`);
    expect(performance.now() - began).toBeLessThan(2000);
  });
  it("read versions 2.1, 3 and 4", () => {
    const v2 = "BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:M=C3=BCller;J=C3=B6=\r\nrg\r\nTEL;CELL:0151 234567\r\nEMAIL;INTERNET;PREF:j@x.test\r\nEND:VCARD\r\n";
    const v3 = "BEGIN:VCARD\nVERSION:3.0\nN:Lovelace;Ada;;;\nFN:Ada Love\n lace\nitem1.EMAIL;type=INTERNET:old@x.test\nitem1.X-ABLabel:Old\nEMAIL;type=INTERNET;type=pref:ada@x.test\nORG:Acme\\; Co;Research\nCATEGORIES:A\\,B,C\nX-SOCIALPROFILE;type=twitter:https://t.test/ada\nX-SOCIALPROFILE:x-apple:ada\nEND:VCARD\n";
    const v4 = 'BEGIN:VCARD\nVERSION:4.0\nFN:Bo\nTEL;VALUE=uri;TYPE="voice,home":tel:+1-555-0100\nEMAIL;PREF=1:mailto:bo@x.test\nNOTE:a:b\nEND:VCARD';
    const { people } = ok(contactsFromVCards(`\ufeff${v2}${v3}\n${v4}`));
    expect(people).toMatchObject([
      { row: 1, name: "Jörg Müller", phones: ["0151 234567"], emails: ["j@x.test"] },
      { row: 2, name: "Ada Lovelace", emails: ["ada@x.test", "old@x.test"], company: "Acme; Co", tags: ["A,B", "C"], links: ["https://t.test/ada"] },
      { row: 3, name: "Bo", phones: ["+1-555-0100"], emails: ["bo@x.test"], about: "a:b" },
    ]);
  });
  it("aren't added from inside another, and a file that's cut off isn't read", () => {
    const nested = "BEGIN:VCARD\nFN:Ada\nAGENT:\nBEGIN:VCARD\nFN:Helper\nEND:VCARD\nTITLE:Boss\nEND:VCARD";
    expect(ok(contactsFromVCards(nested)).people).toMatchObject([{ name: "Ada", role: "Boss" }]);
    expect(contactsFromVCards("BEGIN:VCARD\nFN:Ada")).toHaveProperty("problem");
    expect(contactsFromVCards("hello")).toHaveProperty("problem");
  });
});
