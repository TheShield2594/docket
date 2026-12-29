/** Finds contacts that are probably the same person. Pure: no database. */

export interface Matchable {
  name: string;
  emails: readonly string[];
  phones: readonly string[];
  company: string;
}
export interface Match<T> {
  with: T;
  /** From 0 to 1. */
  score: number;
  /** In words, the strongest reason first. */
  why: string[];
}
/** From here on, two contacts are shown as likely the same. */
export const LIKELY = 0.6;

const TITLES = new Set("mr mrs ms miss mx dr prof sir jr sr phd md".split(" "));
export const nameWords = (name: string): string[] =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]+/g, "")
    .toLowerCase()
    .replace(/['’.]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !TITLES.has(w));
/** Whatever order the parts of a name are in. */
const nameKey = (words: readonly string[]): string => [...words].sort().join(" ");
/** The end of a number, so that one written with a country code matches one without. Null if it's too short to say much. */
export const phoneKey = (phone: string): string | null => {
  const digits = phone.replace(/(?:ext|x)\.?\s*\d+$/i, "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-9) : null;
};
const companyKey = (company: string): string => nameWords(company).filter((w) => !["ltd", "limited", "inc", "llc", "plc", "gmbh", "co", "corp", "the"].includes(w)).join(" ");

/** Whether one letter added, left out, changed or swapped with the next makes the one into the other. */
export function oneTypo(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

interface Ready<T> {
  of: T;
  emails: Set<string>;
  phones: Set<string>;
  words: string[];
  key: string;
  company: string;
}
const ready = <T extends Matchable>(of: T): Ready<T> => {
  const words = nameWords(of.name);
  return { of, emails: new Set(of.emails.map((e) => e.toLowerCase())), phones: new Set(of.phones.flatMap((p) => phoneKey(p) ?? [])), words, key: nameKey(words), company: companyKey(of.company) };
};
const shares = (a: Set<string>, b: Set<string>): boolean => [...a].some((x) => b.has(x));

function similarNames(a: Ready<unknown>, b: Ready<unknown>): boolean {
  if (a.words.length < 2 || b.words.length < 2) return false;
  if (a.key.length >= 8 && oneTypo(a.key, b.key)) return true;
  // "A. Lovelace" or "Ade Lovelace" for "Adelaide Lovelace".
  const [x, y] = [a.words[0]!, b.words[0]!];
  return a.words.at(-1) === b.words.at(-1) && (x.startsWith(y) || y.startsWith(x));
}

function compare(a: Ready<unknown>, b: Ready<unknown>): { score: number; why: string[] } {
  const why: string[] = [];
  if (shares(a.emails, b.emails)) return { score: 1, why: ["the same email address"] };
  let score = 0;
  // Several people can have an office's number, so it takes more than that.
  if (shares(a.phones, b.phones)) (score += 0.5), why.push("the same phone number");
  if (a.key && a.key === b.key) (score += 0.6), why.push("the same name");
  else if (similarNames(a, b)) (score += 0.35), why.push("a similar name");
  else return { score, why };
  if (a.company && a.company === b.company) (score += 0.25), why.push("the same company");
  else if (a.company && b.company) score -= 0.15;
  return { score: Math.round(Math.min(0.99, Math.max(0, score)) * 100) / 100, why };
}
/** How likely two contacts are the same person, and why. */
export const scoreMatch = (a: Matchable, b: Matchable): { score: number; why: string[] } => compare(ready(a), ready(b));

/** Everything that could make two match shares one of these, so not every pair has to be compared. */
const blocks = (r: Ready<unknown>): string[] => {
  const [first, last] = [r.words[0], r.words.at(-1)];
  return [
    ...[...r.emails].map((e) => `e:${e}`),
    ...[...r.phones].map((p) => `p:${p}`),
    ...(r.key ? [`n:${r.key}`] : []),
    ...(r.words.length > 1 ? [`l:${last}:${first![0]}`, `f:${first}:${last![0]}`] : []),
  ];
};

/** Looks people up among others, some of which can be added on the way. */
export function createMatcher<T extends Matchable>(people: Iterable<T> = []) {
  const at = new Map<string, Ready<T>[]>();
  const add = (p: T): void => {
    const r = ready(p);
    for (const b of new Set(blocks(r))) {
      const has = at.get(b);
      if (has) has.push(r);
      else at.set(b, [r]);
    }
  };
  for (const p of people) add(p);
  return {
    add,
    /** The likely ones, best first. */
    find(p: Matchable, least = LIKELY): Match<T>[] {
      const r = ready(p);
      const near = new Set(blocks(r).flatMap((b) => at.get(b) ?? []));
      return [...near].flatMap((x) => (x.of === p ? [] : [{ with: x.of, ...compare(r, x) }])).filter((m) => m.score >= least).sort((a, b) => b.score - a.score);
    },
  };
}

/** Every pair that's likely the same person, best first, each once. */
export function findPairs<T extends Matchable>(people: readonly T[], most = 200): { a: T; b: T; score: number; why: string[] }[] {
  const seen = createMatcher<T>();
  const pairs: { a: T; b: T; score: number; why: string[] }[] = [];
  for (const p of people) {
    for (const m of seen.find(p)) pairs.push({ a: m.with, b: p, score: m.score, why: m.why });
    seen.add(p);
  }
  return pairs.sort((x, y) => y.score - x.score).slice(0, most);
}
