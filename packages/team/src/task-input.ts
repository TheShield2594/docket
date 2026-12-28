/**
 * Natural-language quick add for tasks. Pure: dates are worked out from the
 * caller's `today`, and projects are matched from the list passed in.
 */
import { normalizeRepeatRule } from "./task-repeat";

export interface QuickTaskProject {
  id: string;
  name: string;
}

export interface QuickTaskOptions {
  /** `YYYY-MM-DD` where the person is. */
  today: string;
  projects?: QuickTaskProject[] | undefined;
}

export interface ParsedQuickTask {
  title: string;
  dueOn?: string | undefined;
  /** 0 none, 1 low, 2 high, 3 urgent. */
  priority?: number | undefined;
  projectId?: string | undefined;
  /** The raw `#name` given, whether or not it matched a project. */
  projectHint?: string | undefined;
  /** Canonical rule: `daily`, `weekdays`, `weekly:2`, and so on. */
  repeatRule?: string | undefined;
  /** The pieces of text taken out of the title. */
  matchedTokens: string[];
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};
export const WEEKDAYS: Record<string, number> = {
  mon: 0, monday: 0,
  tue: 1, tues: 1, tuesday: 1,
  wed: 2, weds: 2, wednesday: 2,
  thu: 3, thur: 3, thurs: 3, thursday: 3,
  fri: 4, friday: 4,
  sat: 5, saturday: 5,
  sun: 6, sunday: 6,
};
export const MONTH_NAMES = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
export const DAY_NAMES = "mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|n(?:esday)?)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";

const TOKEN_RE = new RegExp(
  [
    `(?<repeat>\\bevery\\s+(?:(?:\\d+)\\s+)?(?:days?|weekdays?|weeks?|months?|years?)\\b)`,
    `(?<inDays>\\bin\\s+\\d+\\s+days?\\b)`,
    `(?<nextDow>\\bnext\\s+(?:${DAY_NAMES})\\b)`,
    `(?<weekday>\\b(?:${DAY_NAMES})\\b)`,
    `(?<iso>\\b\\d{4}-\\d{2}-\\d{2}\\b)`,
    `(?<monthDay>\\b(?:${MONTH_NAMES})\\s+\\d{1,2}(?:st|nd|rd|th)?\\b)`,
    `(?<dayMonth>\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH_NAMES})\\b)`,
    `(?<named>\\b(?:today|tomorrow|yesterday)\\b)`,
    `(?<priority>(?<![\\p{L}\\p{N}._-])(?:!!|![123]|[pP][123])(?![\\p{L}\\p{N}._-]))`,
    `(?<project>(?<!\\S)#(?:"[^"\\n]{1,80}"|[\\p{L}\\p{N}][\\p{L}\\p{N}_-]{0,79}))`,
  ].join("|"),
  "giu",
);

interface DateParts {
  y: number;
  m: number;
  d: number;
}

export function readDate(value: string | undefined): DateParts | null {
  if (!value) return null;
  const match = DATE_RE.exec(value);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const at = new Date(Date.UTC(y, m - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return null;
  return { y, m, d };
}

const pad = (n: number): string => String(n).padStart(2, "0");
const format = (y: number, m: number, d: number): string => `${String(y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInMonth = (y: number, m: number): number => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;

function addDays(date: DateParts, days: number): string {
  const at = new Date(Date.UTC(date.y, date.m - 1, date.d + days));
  return format(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
}
function weekday(date: DateParts): number {
  return (new Date(Date.UTC(date.y, date.m - 1, date.d)).getUTCDay() + 6) % 7;
}
function compare(a: DateParts, b: DateParts): number {
  return a.y - b.y || a.m - b.m || a.d - b.d;
}

function parseMonthDay(text: string): { month: number; day: number } | null {
  const m = /^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?$/i.exec(text);
  if (m) {
    const month = MONTHS[m[1]!.toLowerCase()];
    const day = Number(m[2]);
    return month && day >= 1 && day <= 31 ? { month, day } : null;
  }
  const d = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)$/i.exec(text);
  if (d) {
    const month = MONTHS[d[2]!.toLowerCase()];
    const day = Number(d[1]);
    return month && day >= 1 && day <= 31 ? { month, day } : null;
  }
  return null;
}

/** "Oct 5" means the next 5 October on or after today. */
export function namedDate(text: string, today: DateParts): string | null {
  const parsed = parseMonthDay(text);
  if (!parsed) return null;
  // Nine years covers a 29 February after any non-leap year.
  for (let year = today.y; year <= today.y + 9; year++) {
    if (parsed.day > daysInMonth(year, parsed.month)) continue;
    const candidate: DateParts = { y: year, m: parsed.month, d: parsed.day };
    if (compare(candidate, today) >= 0) return format(candidate.y, candidate.m, candidate.d);
  }
  return null;
}

const squash = (value: string): string => value.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();

const PRIORITY: Record<string, number> = { "1": 3, "2": 2, "3": 1 };

export function parseQuickTask(raw: string, opts: QuickTaskOptions): ParsedQuickTask {
  const today = readDate(opts.today);
  const projects = opts.projects ?? [];
  const input = raw.trim();
  if (!input) return { title: "", matchedTokens: [] };

  let dueOn: string | undefined;
  let priority: number | undefined;
  let projectId: string | undefined;
  let projectHint: string | undefined;
  let repeatRule: string | undefined;
  const matchedTokens: string[] = [];
  const cuts: { start: number; end: number }[] = [];

  const consume = (start: number, end: number, token: string) => {
    cuts.push({ start, end });
    matchedTokens.push(token);
  };

  for (const match of input.matchAll(TOKEN_RE)) {
    const groups = match.groups ?? {};
    const token = match[0];
    const start = match.index ?? 0;
    const end = start + token.length;

    if (groups.repeat) {
      const rule = normalizeRepeatRule(token);
      if (rule) {
        repeatRule = rule;
        consume(start, end, token);
      }
      continue;
    }
    if (groups.inDays) {
      if (!today) continue;
      const n = Number(/\d+/.exec(token)?.[0]);
      if (Number.isInteger(n) && n >= 0 && n <= 36_600) {
        dueOn = addDays(today, n);
        consume(start, end, token);
      }
      continue;
    }
    if (groups.nextDow) {
      if (!today) continue;
      const day = WEEKDAYS[token.split(/\s+/)[1]!.toLowerCase()];
      if (day === undefined) continue;
      const delta = ((day - weekday(today) + 7) % 7) || 7;
      dueOn = addDays(today, delta);
      consume(start, end, token);
      continue;
    }
    if (groups.weekday) {
      if (!today) continue;
      const day = WEEKDAYS[token.toLowerCase()];
      if (day === undefined) continue;
      dueOn = addDays(today, (day - weekday(today) + 7) % 7);
      consume(start, end, token);
      continue;
    }
    if (groups.iso) {
      if (readDate(token)) {
        dueOn = token;
        consume(start, end, token);
      }
      continue;
    }
    if (groups.monthDay || groups.dayMonth) {
      if (!today) continue;
      const date = namedDate(token, today);
      if (date) {
        dueOn = date;
        consume(start, end, token);
      }
      continue;
    }
    if (groups.named) {
      if (!today) continue;
      const word = token.toLowerCase();
      dueOn = addDays(today, word === "tomorrow" ? 1 : word === "yesterday" ? -1 : 0);
      consume(start, end, token);
      continue;
    }
    if (groups.priority) {
      const trimmed = token.trim();
      if (trimmed === "!!") priority = 2;
      else {
        const digit = trimmed.slice(-1);
        priority = PRIORITY[digit];
      }
      consume(start, end, token);
      continue;
    }
    if (groups.project) {
      const rawHint = token.slice(1).replace(/^"|"$/g, "");
      projectHint = rawHint;
      const wanted = squash(rawHint);
      const found = projects.find((p) => squash(p.name) === wanted || p.id === rawHint);
      if (found) {
        projectId = found.id;
        consume(start, end, token);
      }
      continue;
    }
  }

  let title = "";
  let cursor = 0;
  for (const cut of cuts.sort((a, b) => a.start - b.start)) {
    if (cut.start > cursor) title += input.slice(cursor, cut.start);
    cursor = Math.max(cursor, cut.end);
  }
  if (cursor < input.length) title += input.slice(cursor);
  title = title.replace(/\s+/g, " ").trim();
  if (!title) title = input;

  const result: ParsedQuickTask = { title, matchedTokens };
  if (dueOn !== undefined) result.dueOn = dueOn;
  if (priority !== undefined) result.priority = priority;
  if (projectId !== undefined) result.projectId = projectId;
  if (projectHint !== undefined) result.projectHint = projectHint;
  if (repeatRule !== undefined) result.repeatRule = repeatRule;
  return result;
}
