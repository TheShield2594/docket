/** Contacts in files: CSV as spreadsheets and other address books write it, and vCard. Pure: no database. */
import { toCsv } from "@platform/core";
import { crmValueText, linkKey, webAddress, type CrmField } from "./crm";
import { CONTACT_STAGE_LABEL, CONTACT_STAGES, type ContactStage } from "./model";

/** Someone as a file describes them. Nothing here has been checked yet. */
export interface FileContact {
  /** Where in the file they are, as people count: the row of a table, or which card it is. */
  row: number;
  name: string;
  emails: string[];
  phones: string[];
  company: string;
  role: string;
  website: string;
  links: string[];
  tags: string[];
  about: string;
  stage?: ContactStage | undefined;
  /** Columns called the same as one of the team's own fields, by its ID. */
  custom: Record<string, string>;
}
const nobody = (row: number): FileContact => ({ row, name: "", emails: [], phones: [], company: "", role: "", website: "", links: [], tags: [], about: "", custom: {} });
const one = (text: string): string => text.replace(/\s+/g, " ").trim();
const unique = (list: readonly string[], key: (x: string) => string = (x) => x.toLowerCase()): string[] => {
  const out = new Map<string, string>();
  for (const x of list.map((y) => y.trim())) if (x && !out.has(key(x))) out.set(key(x), x);
  return [...out.values()];
};
const digits = (p: string): string => p.replace(/[^\d+]/g, "") || p;
const tidy = (c: FileContact): FileContact => {
  const emails = unique(c.emails.map((e) => e.replace(/^mailto:/i, "").toLowerCase()));
  return { ...c, name: one(c.name) || one(c.company) || emails[0] || "", emails, phones: unique(c.phones.map((p) => one(p.replace(/^tel:/i, ""))), digits), company: one(c.company), role: one(c.role), links: unique(c.links, linkKey), tags: unique(c.tags.map(one)), about: c.about.trim() };
};

/* ---- CSV ---- */

type Part = "name" | "first" | "middle" | "last" | "emails" | "phones" | "company" | "role" | "website" | "links" | "tags" | "about" | "stage";
/** What columns are called here and in what Google, Outlook, Apple and others export, without spaces or signs. Numbers are taken off first. */
const COLUMNS: Record<Part, string[]> = {
  name: ["name", "fullname", "displayname", "contact", "contactname"],
  first: ["firstname", "givenname", "forename"],
  middle: ["middlename", "additionalname"],
  last: ["lastname", "familyname", "surname"],
  emails: ["email", "emails", "emailaddress", "mail", "otheremails", "emailvalue", "primaryemail", "secondaryemail", "workemail", "homeemail"],
  phones: ["phone", "phones", "phonenumber", "telephone", "tel", "mobile", "mobilephone", "cell", "cellphone", "businessphone", "homephone", "workphone", "companymainphone", "primaryphone", "otherphone", "otherphones", "phonevalue"],
  company: ["company", "organization", "organisation", "companyname", "organizationname", "organisationname", "employer"],
  role: ["role", "jobtitle", "title", "position", "organizationtitle", "organisationtitle"],
  website: ["website", "web", "webpage", "url", "homepage", "websitevalue"],
  links: ["links", "social", "sociallinks", "socials", "linkedin", "linkedinurl", "twitter", "x", "mastodon", "bluesky", "instagram", "facebook", "github"],
  tags: ["tags", "tag", "labels", "label", "categories", "groups", "groupmembership"],
  about: ["about", "notes", "note", "description", "comments"],
  stage: ["stage", "status"],
};
const PART = new Map(Object.entries(COLUMNS).flatMap(([part, names]) => names.map((n) => [n, part as Part])));
const headerKey = (h: string): string => h.toLowerCase().replace(/[^\p{L}]+/gu, "");
/** Several in one cell. Google puts `:::` between them. Ours have a backslash before anything in a value that would part it. */
function several(cell: string, by = ",;\n"): string[] {
  const out = [""];
  for (let i = 0; i < cell.length; i++) {
    if (cell[i] === "\\" && ",;:\\".includes(cell[i + 1] ?? " ")) out[out.length - 1] += cell[++i]!;
    else if (cell.startsWith(":::", i)) out.push(""), (i += 2);
    else if (by.includes(cell[i]!)) out.push("");
    else out[out.length - 1] += cell[i]!;
  }
  return out.map((x) => x.trim()).filter(Boolean);
}
/** Numbers can have commas and brackets in them, so those don't part them. */
const phonesIn = (cell: string): string[] => several(cell, ";\n");
const inCell = (list: readonly string[], by = "; "): string => list.map((x) => x.replace(/[\\,;]|:(?=::)/g, "\\$&")).join(by);
/** What one of the team's own fields is called in a file when one of our columns could be called that too. */
const ownHeader = (name: string): string => (PART.has(headerKey(name)) ? `${name} (field)` : name);

/** The people in a table whose first row says what the columns are. `ignored` has the columns nothing was made of. */
export function contactsFromTable(table: readonly string[][], fields: readonly CrmField[] = []): { people: FileContact[]; ignored: string[] } | { problem: string } {
  const [head, ...lines] = table;
  if (!head) return { problem: "That file is empty." };
  const heads = head.map((h) => one(h).toLowerCase());
  const columns = head.map((h, i): { part?: Part; field?: string } => {
    // A field of the team's own comes first: it was given that name on purpose. Unless it's there under its longer name, as in our own files.
    const own = fields.find((f) => heads[i] === ownHeader(f.name).toLowerCase()) ?? fields.find((f) => heads[i] === f.name.toLowerCase() && !heads.includes(ownHeader(f.name).toLowerCase()));
    return own ? { field: own.id } : { part: PART.get(headerKey(h))! };
  });
  if (!columns.some((c) => c.part && ["name", "first", "last", "emails", "company"].includes(c.part))) return { problem: "None of its columns are for a name or an email address. The first row has to say what each column is." };
  const ignored = head.filter((h, i) => h.trim() && !columns[i]!.part && !columns[i]!.field && lines.some((l) => l[i]?.trim()));
  const people = lines.map((line, n) => {
    const c = nobody(n + 2);
    const names: Partial<Record<Part, string>> = {};
    columns.forEach(({ part, field }, i) => {
      const cell = (line[i] ?? "").trim();
      if (!cell) return;
      if (field) c.custom[field] = cell;
      else if (part === "name" || part === "first" || part === "middle" || part === "last") names[part] ??= cell;
      else if (part === "emails") c.emails.push(...several(cell));
      else if (part === "phones") c.phones.push(...phonesIn(cell));
      else if (part === "links") c.links.push(...several(cell));
      else if (part === "tags") c.tags.push(...several(cell).map((t) => t.replace(/^\*\s*/, "")).filter((t) => !/^my ?contacts$/i.test(t)));
      else if (part === "stage") c.stage = CONTACT_STAGES.find((s) => s === cell.toLowerCase() || CONTACT_STAGE_LABEL[s].toLowerCase() === cell.toLowerCase());
      else if (part) c[part] ||= cell;
    });
    c.name = names.name ?? [names.first, names.middle, names.last].filter(Boolean).join(" ");
    return tidy(c);
  });
  return { people, ignored };
}

/** What can be written to a file. */
export interface OutContact {
  name: string;
  emails: string[];
  phones: string[];
  company: string;
  role: string;
  website: string;
  links: string[];
  tags: string[];
  about: string;
  stage: ContactStage;
  custom: Record<string, string | number | boolean>;
}
/** Can be imported again as it is. */
export function contactsToCsv(people: readonly OutContact[], fields: readonly CrmField[]): string {
  return toCsv([
    ["Name", "Email", "Other emails", "Phone", "Other phones", "Company", "Role", "Stage", "Website", "Links", "Tags", "About", ...fields.map((f) => ownHeader(f.name))],
    ...people.map((p) => [p.name, inCell(p.emails.slice(0, 1)), inCell(p.emails.slice(1)), inCell(p.phones.slice(0, 1)), inCell(p.phones.slice(1)), p.company, p.role, CONTACT_STAGE_LABEL[p.stage], p.website, inCell(p.links), inCell(p.tags, ", "), p.about, ...fields.map((f) => crmValueText(p.custom[f.id]))]),
  ]);
}

/* ---- vCard ---- */

interface Line {
  name: string;
  params: Record<string, string>;
  value: string;
}
/** Where the value starts: the first colon that isn't in quotes. */
function readLine(text: string): Line | null {
  let quoted = false;
  let at = -1;
  let from = 0;
  const before: string[] = [];
  for (let i = 0; i < text.length && at < 0; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && (text[i] === ":" || text[i] === ";")) {
      before.push(text.slice(from, i));
      from = i + 1;
      if (text[i] === ":") at = i;
    }
  }
  if (at < 1) return null;
  const [name, ...params] = before;
  return {
    // `item1.EMAIL` is Apple's way to say which label goes with it.
    name: name!.replace(/^[\w-]+\./, "").toUpperCase(),
    params: Object.fromEntries(params.map((p) => {
      const [k, ...v] = p.split("=");
      // Version 2.1 leaves out what kind of parameter it is.
      return v.length ? [k!.toUpperCase(), v.join("=").replace(/^"|"$/g, "")] : [k!.toUpperCase() === "QUOTED-PRINTABLE" ? "ENCODING" : "TYPE", k!];
    })),
    value: text.slice(at + 1),
  };
}
function quotedPrintable(text: string, charset: string | undefined): string {
  const bytes: number[] = [];
  const raw = new TextEncoder();
  for (let i = 0; i < text.length; ) {
    const hex = text[i] === "=" ? /^=([0-9A-F]{2})/i.exec(text.slice(i, i + 3)) : null;
    if (hex) bytes.push(parseInt(hex[1]!, 16));
    else bytes.push(...raw.encode(String.fromCodePoint(text.codePointAt(i)!)));
    i += hex ? 3 : text.codePointAt(i)! > 0xffff ? 2 : 1;
  }
  try {
    return new TextDecoder(charset || "utf-8").decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
}
const unescapeText = (v: string): string => v.replace(/\\([\\,;:nN])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));
/** Cuts at a separator that isn't escaped. */
function parts(v: string, by: string): string[] {
  const out = [""];
  for (let i = 0; i < v.length; i++) {
    if (v[i] === "\\" && i + 1 < v.length) out[out.length - 1] += v[i]! + v[++i]!;
    else if (v[i] === by) out.push("");
    else out[out.length - 1] += v[i]!;
  }
  return out.map((x) => unescapeText(x).trim());
}

/** The people in a vCard file, version 2.1, 3 or 4. */
export function contactsFromVCards(text: string): { people: FileContact[]; ignored: string[] } | { problem: string } {
  // A line that starts with a space goes on from the one before.
  const lines = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const people: FileContact[] = [];
  let card: { c: FileContact; full: string; parts: string } | null = null;
  let inside = 0;
  let started = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = readLine(lines[i]!);
    if (!l) continue;
    if (l.name === "BEGIN" && l.value.trim().toUpperCase() === "VCARD") {
      // One inside another, such as for an assistant, isn't someone to add.
      if (card) inside++;
      else card = { c: nobody(++started), full: "", parts: "" };
      continue;
    }
    if (!card) continue;
    if (l.name === "END" && l.value.trim().toUpperCase() === "VCARD") {
      if (inside) inside--;
      else {
        people.push(tidy({ ...card.c, name: card.full || card.parts }));
        card = null;
      }
      continue;
    }
    if (inside) continue;
    if (l.params.ENCODING?.toUpperCase() === "QUOTED-PRINTABLE") {
      while (l.value.endsWith("=") && i + 1 < lines.length) l.value = l.value.slice(0, -1) + lines[++i]!;
      l.value = quotedPrintable(l.value, l.params.CHARSET);
    }
    const { c } = card;
    const value = unescapeText(l.value).trim();
    if (!value) continue;
    switch (l.name) {
      case "FN":
        card.full ||= value;
        break;
      case "N": {
        const [last, first, middle] = parts(l.value, ";");
        card.parts ||= [first, middle, last].filter(Boolean).join(" ");
        break;
      }
      case "EMAIL":
        if (/(?:^|,)pref(?:,|$)/i.test(l.params.TYPE ?? "") || l.params.PREF === "1") c.emails.unshift(value);
        else c.emails.push(value);
        break;
      case "TEL":
        c.phones.push(value);
        break;
      case "ORG":
        c.company ||= parts(l.value, ";")[0] ?? "";
        break;
      case "TITLE":
        c.role = value;
        break;
      case "ROLE":
        c.role ||= value;
        break;
      case "URL":
        if (c.website) c.links.push(value);
        else c.website = value;
        break;
      case "X-SOCIALPROFILE":
      case "SOCIALPROFILE":
        if (webAddress(value) && /^https?:/i.test(value)) c.links.push(value);
        break;
      case "CATEGORIES":
        c.tags.push(...parts(l.value, ","));
        break;
      case "NOTE":
        c.about = [c.about, value].filter(Boolean).join("\n");
        break;
    }
  }
  if (!started) return { problem: "That doesn't read as a vCard file." };
  if (card) return { problem: "That file stops in the middle of a card. It may not have been copied whole." };
  return { people, ignored: [] };
}

const escapeText = (v: string): string => v.replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\r?\n/g, "\\n");
/** Lines are at most 75 bytes, and no character is cut in two. */
function fold(line: string): string {
  const out: string[] = [];
  let part = "";
  let size = 0;
  for (const c of line) {
    const n = new TextEncoder().encode(c).length;
    if (size + n > 74) {
      out.push(part);
      [part, size] = ["", 1];
    }
    part += c;
    size += n;
  }
  return [...out, part].join("\r\n ");
}
/** Version 3, which every address book reads. */
export function contactsToVCards(people: readonly OutContact[]): string {
  return people
    .map((p) => {
      const words = p.name.split(" ");
      const last = words.length > 1 ? words.at(-1)! : "";
      const first = last ? words.slice(0, -1).join(" ") : p.name;
      const lines = [
        "BEGIN:VCARD",
        "VERSION:3.0",
        `FN:${escapeText(p.name)}`,
        `N:${escapeText(last)};${escapeText(first)};;;`,
        ...p.emails.map((e, i) => `EMAIL;TYPE=INTERNET${i ? "" : ",PREF"}:${escapeText(e)}`),
        ...p.phones.map((t) => `TEL:${escapeText(t)}`),
        ...(p.company ? [`ORG:${escapeText(p.company)}`] : []),
        ...(p.role ? [`TITLE:${escapeText(p.role)}`] : []),
        ...[p.website, ...p.links].filter(Boolean).map((u) => `URL:${u}`),
        ...(p.tags.length ? [`CATEGORIES:${p.tags.map(escapeText).join(",")}`] : []),
        ...(p.about ? [`NOTE:${escapeText(p.about)}`] : []),
        "END:VCARD",
      ];
      return lines.map((l) => `${fold(l)}\r\n`).join("");
    })
    .join("");
}
