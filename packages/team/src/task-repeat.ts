/**
 * Recurring tasks. Dates are date-only `YYYY-MM-DD` strings and all arithmetic
 * uses UTC calendar fields, so clocks changing never shifts a due date.
 */

export const REPEAT_FREQUENCIES = ["daily", "weekdays", "weekly", "monthly", "yearly"] as const;
export type RepeatFrequency = (typeof REPEAT_FREQUENCIES)[number];

export interface RepeatRule {
  frequency: RepeatFrequency;
  /** Every N occurrences. Weekdays always repeat every weekday. */
  interval: number;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_INTERVAL = 999;

function validDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = DATE_RE.exec(value);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const at = new Date(Date.UTC(y, mo - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return null;
  return value;
}

const pad = (n: number): string => String(n).padStart(2, "0");
const format = (y: number, m: number, d: number): string => `${String(y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInMonth = (y: number, m: number): number => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;

function parseDateParts(value: string): { y: number; m: number; d: number } {
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  return { y, m, d };
}

function addDays(value: string, days: number): string {
  const { y, m, d } = parseDateParts(value);
  const at = new Date(Date.UTC(y, m - 1, d + days));
  return format(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
}

/** Monday is 0, Sunday is 6. */
function weekdayOf(value: string): number {
  const { y, m, d } = parseDateParts(value);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

const UNIT_FREQ: Record<string, RepeatFrequency> = {
  day: "daily",
  days: "daily",
  weekday: "weekdays",
  weekdays: "weekdays",
  week: "weekly",
  weeks: "weekly",
  month: "monthly",
  months: "monthly",
  year: "yearly",
  years: "yearly",
};

/**
 * Reads either the stored form (`daily`, `weekdays`, `weekly`, `monthly`,
 * `yearly`, or with an interval such as `weekly:2`) or natural text such as
 * `every 2 weeks`. Returns null when it isn't a repeat rule.
 */
export function parseRepeatRule(value: string | null | undefined): RepeatRule | null {
  if (!value) return null;
  const text = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return null;
  const stored = /^(daily|weekdays|weekly|monthly|yearly)(?::(\d+))?$/.exec(text);
  if (stored) {
    const frequency = stored[1] as RepeatFrequency;
    const interval = stored[2] === undefined ? 1 : Number(stored[2]);
    if (!Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL) return null;
    if (frequency === "weekdays" && interval !== 1) return null;
    return { frequency, interval };
  }
  const every = /^every (?:(?:(\d+) )?(day|days|weekday|weekdays|week|weeks|month|months|year|years))$/.exec(text);
  if (!every) return null;
  const interval = every[1] === undefined ? 1 : Number(every[1]);
  const frequency = UNIT_FREQ[every[2]!]!;
  if (!Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL) return null;
  if (frequency === "weekdays" && interval !== 1) return null;
  return { frequency, interval };
}

/** The canonical stored value, or null when the rule isn't valid. */
export function normalizeRepeatRule(value: string | RepeatRule | null | undefined): string | null {
  const rule = typeof value === "string" || value === null || value === undefined ? parseRepeatRule(value) : parseRepeatRule(value.frequency === "weekdays" ? "weekdays" : `${value.frequency}:${value.interval}`);
  if (!rule) return null;
  return rule.interval > 1 ? `${rule.frequency}:${rule.interval}` : rule.frequency;
}

/** How a rule reads in the interface, such as "Every 2 weeks". */
export function formatRepeatRule(value: string | RepeatRule | null | undefined): string {
  const rule = typeof value === "string" || value === null || value === undefined ? parseRepeatRule(value) : parseRepeatRule(value.frequency === "weekdays" ? "weekdays" : `${value.frequency}:${value.interval}`);
  if (!rule) return "";
  if (rule.frequency === "weekdays") return "Every weekday";
  const unit = { daily: "day", weekly: "week", monthly: "month", yearly: "year" }[rule.frequency as Exclude<RepeatFrequency, "weekdays">];
  return rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}s`;
}

function occurrence(due: { y: number; m: number; d: number }, rule: RepeatRule, n: number): string | null {
  if (rule.frequency === "daily") {
    const at = new Date(Date.UTC(due.y, due.m - 1, due.d + n * rule.interval));
    if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1 || at.getUTCFullYear() > 9999) return null;
    return format(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
  }
  if (rule.frequency === "weekly") {
    const at = new Date(Date.UTC(due.y, due.m - 1, due.d + n * 7 * rule.interval));
    if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1 || at.getUTCFullYear() > 9999) return null;
    return format(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
  }
  if (rule.frequency === "monthly") {
    const total = due.m - 1 + n * rule.interval;
    const y = due.y + Math.floor(total / 12);
    const m = ((total % 12) + 12) % 12 + 1;
    if (y < 1 || y > 9999) return null;
    return format(y, m, Math.min(due.d, daysInMonth(y, m)));
  }
  if (rule.frequency === "yearly") {
    const y = due.y + n * rule.interval;
    if (y < 1 || y > 9999) return null;
    const d = due.m === 2 && due.d === 29 && !leap(y) ? 28 : Math.min(due.d, daysInMonth(y, due.m));
    return format(y, due.m, d);
  }
  return null;
}

function nextWeekdayAfter(value: string): string {
  let next = addDays(value, 1);
  while (weekdayOf(next) >= 5) next = addDays(next, 1);
  return next;
}

const dayNumber = (value: string): number => {
  const { y, m, d } = parseDateParts(value);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
};

/**
 * The next due date after `dueOn` for `rule`, never landing on or before
 * `today`: a daily task finished a week late goes due tomorrow, not in the
 * past. When `dueOn` is missing the schedule starts from `today`.
 *
 * `anchorOn` keeps the original date of a series when `dueOn` is a clamped
 * occurrence, such as January 31 becoming February 28 for a monthly task.
 */
export function nextDueOn(dueOn: string | null | undefined, rule: string | RepeatRule | null | undefined, today: string, anchorOn?: string | null): string | null {
  const parsed = typeof rule === "string" || rule === null || rule === undefined ? parseRepeatRule(rule) : parseRepeatRule(rule.frequency === "weekdays" ? "weekdays" : `${rule.frequency}:${rule.interval}`);
  const start = validDate(today);
  if (!parsed || !start) return null;
  const due = validDate(dueOn);
  const anchor = validDate(anchorOn) ?? due ?? start;
  const cutoff = due && due > start ? due : start;

  if (parsed.frequency === "weekdays") return nextWeekdayAfter(anchor > cutoff ? anchor : cutoff);

  if (parsed.frequency === "daily" || parsed.frequency === "weekly") {
    const step = parsed.frequency === "daily" ? parsed.interval : 7 * parsed.interval;
    const elapsed = dayNumber(cutoff) - dayNumber(anchor);
    const n = elapsed < 0 ? 1 : Math.floor(elapsed / step) + 1;
    const next = occurrence(parseDateParts(anchor), parsed, n);
    return next && next > cutoff ? next : null;
  }

  const anchorParts = parseDateParts(anchor);
  const cutoffParts = parseDateParts(cutoff);
  const months = (cutoffParts.y - anchorParts.y) * 12 + (cutoffParts.m - anchorParts.m);
  const steps = parsed.frequency === "monthly" ? months : cutoffParts.y - anchorParts.y;
  let n = Math.max(1, Math.floor(steps / parsed.interval));
  let next = occurrence(anchorParts, parsed, n);
  while (next && next <= cutoff) {
    n++;
    next = occurrence(anchorParts, parsed, n);
  }
  return next;
}
