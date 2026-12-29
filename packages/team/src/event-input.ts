/**
 * An event from one line, such as "lunch with Sam tomorrow 1pm". Pure: days and
 * times are worked out from the moment and the time zone passed in, and people
 * are matched from the list. What isn't understood stays in the title.
 */
import type { Repeat } from "./repeat";
import { DAY_NAMES, MONTH_NAMES, namedDate, readDate, WEEKDAYS } from "./task-input";
import { addDays, DAY, dayOf, fromLocal, wallClock } from "./time";

export interface QuickEventOptions {
  now: Date;
  tz: string;
  people?: { id: string; name: string }[] | undefined;
}
export interface ParsedQuickEvent {
  title: string;
  startsAt: Date;
  /** For an all-day event, both are midnight UTC and this is the day after the last. */
  endsAt: Date;
  allDay: boolean;
  /** IDs of people in the workspace. */
  people: string[];
  /** Addresses of people who may not be. */
  guests: string[];
  /** Names that more than one person goes by. */
  unsure: string[];
  /** A link that was given. */
  location: string;
  repeat: Repeat | null;
  /** What wasn't said. */
  assumed: { day: boolean; time: boolean; length: boolean };
}

const HOUR = 60;
/** Marks where something was taken out, so what's on either side doesn't read as one. */
const GAP = "\u0000";
const re = (source: string) => new RegExp(source, "iu");
const LIST = `(?:${DAY_NAMES})s?(?:\\s*(?:,|&|\\band\\b)\\s*(?:and\\s+)?(?:${DAY_NAMES})s?\\b)*`;
const CLOCK = "(?:\\d{1,2}(?:[:.]\\d{2})?\\s*(?:[ap]\\.?m\\b\\.?)|\\d{1,2}[:.]\\d{2}|\\d{1,2}|noon|midday|midnight)";
const DATE = `(?:\\d{4}-\\d{2}-\\d{2}|(?:${MONTH_NAMES})\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+20\\d{2})?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTH_NAMES})(?:,?\\s+20\\d{2})?|(?:next\\s+)?(?:${DAY_NAMES})|today|tomorrow|yesterday)`;
const EMAIL = "[\\w.!#$%&'*+/=?^`{|}~-]+@[\\w-]+(?:\\.[\\w-]+)+";
const PARTS: Record<string, number> = { morning: 9 * HOUR, afternoon: 14 * HOUR, evening: 19 * HOUR };

interface Clock {
  minutes: number;
  /** Neither am, pm nor minutes, so it could be either half of the day. */
  bare: boolean;
  half: "am" | "pm" | null;
}
/** What a clock time says. Null for one no clock shows. */
function clock(text: string): Clock | null {
  const t = text.trim().toLowerCase();
  if (t === "noon" || t === "midday") return { minutes: 12 * HOUR, bare: false, half: "pm" };
  if (t === "midnight") return { minutes: 0, bare: false, half: "am" };
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(?:([ap])\.?m\.?)?$/.exec(t);
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2] ?? 0)];
  if (min > 59 || (m[3] ? h < 1 || h > 12 : h > 23)) return null;
  const half = m[3] === "a" ? "am" : m[3] === "p" ? "pm" : null;
  return { minutes: (half ? (h % 12) + (half === "pm" ? 12 : 0) : h) * HOUR + min, bare: !half && m[2] === undefined, half };
}
/** Three o'clock on its own is in the afternoon. Eight is in the morning, unless it's an evening that's meant. */
const guess = (c: Clock, evening: boolean): number => (c.bare && c.minutes >= HOUR && c.minutes < (evening ? 12 : 8) * HOUR ? c.minutes + 12 * HOUR : c.minutes);

/** Both ends of a range help to say which half of the day is meant: "1-2pm", "11 to 1pm", "9 to 5". */
function between(a: Clock, b: Clock, evening: boolean): [number, number] {
  let from = a.minutes;
  if (a.bare && b.half) {
    const same = (a.minutes % (12 * HOUR)) + (b.half === "pm" ? 12 * HOUR : 0);
    // "10 to 6am" starts the evening before.
    from = a.minutes > 12 * HOUR || same < b.minutes ? (same < b.minutes ? same : a.minutes) : b.half === "am" ? same + 12 * HOUR : a.minutes;
  } else from = guess(a, evening);
  let to = b.minutes;
  // "11pm to 12" is until midnight, and "11am to 12" until noon.
  if (b.bare && to === 12 * HOUR && from >= to) return [from, 24 * HOUR];
  // The next time the clock says that, if it doesn't say which.
  if (!b.half && to <= from && to < 12 * HOUR && to + 12 * HOUR > from) to += 12 * HOUR;
  return [from, to];
}

const weekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
const dayNumber = (name: string): number | undefined => WEEKDAYS[name.toLowerCase()] ?? WEEKDAYS[name.toLowerCase().replace(/s$/, "")];

function dateOf(text: string, today: string): string | null {
  const t = text.trim().toLowerCase().replace(/\s+of\s+/, " ");
  if (t === "today") return today;
  if (t === "tomorrow") return addDays(today, 1);
  if (t === "yesterday") return addDays(today, -1);
  if (/^\d{4}-/.test(t)) return readDate(t) ? t : null;
  const year = /^(.*?),?\s+(20\d{2})$/.exec(t);
  if (year) {
    const found = namedDate(year[1]!, { y: Number(year[2]), m: 1, d: 1 });
    return found?.startsWith(year[2]!) ? found : null;
  }
  const next = t.startsWith("next ");
  const day = dayNumber(next ? t.slice(5).trim() : t);
  if (day !== undefined) return addDays(today, (day - weekday(today) + 7) % 7 || (next ? 7 : 0));
  return namedDate(t, readDate(today)!);
}
function addMonths(day: string, n: number): string {
  const d = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return `${d.toISOString().slice(0, 8)}${String(Math.min(last, Number(day.slice(8)))).padStart(2, "0")}`;
}

const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, other: 2, second: 2, third: 3 };
const numberOf = (x: string | undefined): number => (x === undefined ? 1 : (NUMBERS[x.toLowerCase()] ?? Number(x)));
const FREQ: Record<string, Repeat["freq"]> = { day: "daily", week: "weekly", fortnight: "weekly", month: "monthly", year: "yearly" };

/** Null when there's nothing to read. */
export function parseQuickEvent(raw: string, { now, tz, people = [] }: QuickEventOptions): ParsedQuickEvent | null {
  let rest = raw.replaceAll(GAP, " ").trim();
  if (!rest) return null;
  const today = dayOf(now, tz);
  const nowMinute = (wallClock(now.getTime(), tz) - Date.parse(`${today}T00:00:00Z`)) / 60_000;

  /** Takes the first match out, if `use` can make sense of it. */
  const take = (pattern: string, use: (m: RegExpExecArray) => boolean | void): boolean => {
    const all = new RegExp(pattern, "giu");
    for (let m = all.exec(rest); m; m = all.exec(rest)) {
      if (use(m) === false) continue;
      rest = `${rest.slice(0, m.index)} ${GAP} ${rest.slice(m.index + m[0].length)}`;
      return true;
    }
    return false;
  };

  // ---- Links and addresses, before anything in them is taken for a time or a day

  let location = "";
  take("\\bhttps://[^\\s<>\"']+", (m) => {
    location = m[0].replace(/[.,;:!?)]+$/, "");
    return URL.canParse(location);
  });
  const guests: string[] = [];
  for (let m = re(EMAIL).exec(rest); m; m = re(EMAIL).exec(rest)) {
    guests.push(m[0].toLowerCase());
    // One followed by someone else leaves "with" to them.
    const [before, after] = [rest.slice(0, m.index), rest.slice(m.index + m[0].length)];
    const others = /^\s*(?:,|&|and\b)\s*(?=\S)/iu.exec(after);
    rest = others ? before + after.slice(others[0].length) : `${before.replace(/(?:[,&]|\b(?:and|with|invite|inviting))\s*$/iu, "")} ${GAP} ${after}`;
  }

  // ---- How often

  let repeat: Repeat | null = null;
  let days: number[] = [];
  /** The days in a list. Null if one isn't finished, such as "wedn" on the way to "Wednesday". */
  const listed = (text: string): number[] | null => {
    const found = [...text.matchAll(new RegExp(`\\b(?:${DAY_NAMES})s?\\b`, "giu"))].map((m) => dayNumber(m[0]));
    return found.includes(undefined) ? null : [...new Set(found as number[])].sort((a, b) => a - b);
  };
  const N = "\\d{1,2}|other|second|third|two|three|four|five|six";
  take("\\b(?:every|each)\\s+weekday\\b|\\bon\\s+weekdays\\b", () => {
    [repeat, days] = [{ freq: "weekly", every: 1 }, [0, 1, 2, 3, 4]];
  }) ||
    take(`\\b(?:every|each)\\s+(?:(${N})\\s+)?(day|week|fortnight|month|year)s?\\b(?:\\s+on\\s+(${LIST})\\b)?`, (m) => {
      const every = numberOf(m[1]) * (m[2]!.toLowerCase() === "fortnight" ? 2 : 1);
      const on = m[3] ? listed(m[3]) : [];
      if (every < 1 || !on) return false;
      repeat = { freq: FREQ[m[2]!.toLowerCase()]!, every };
      if (repeat.freq === "weekly") days = on;
    }) ||
    take(`\\b(?:every|each)\\s+(?:(${N})\\s+)?(${LIST})\\b`, (m) => {
      const [every, on] = [numberOf(m[1]), listed(m[2]!)];
      if (every < 1 || !on) return false;
      [repeat, days] = [{ freq: "weekly", every }, on];
    }) ||
    take(`\\b(daily|weekly|fortnightly|monthly|yearly|annually)\\b(?:\\s+on\\s+(${LIST})\\b)?`, (m) => {
      const word = m[1]!.toLowerCase();
      const on = m[2] ? listed(m[2]) : [];
      if (!on) return false;
      repeat = { freq: word === "fortnightly" ? "weekly" : word === "annually" ? "yearly" : (word as Repeat["freq"]), every: word === "fortnightly" ? 2 : 1 };
      if (repeat.freq === "weekly") days = on;
    });
  const adverb = /^(?:daily|weekly|fortnightly|monthly|yearly|annual)(?:ly)?\b/iu.exec(raw.trim());
  // "Weekly review" is what it's called as well as how often it is.
  if (repeat && adverb && rest.trimStart().startsWith(GAP)) rest = `${adverb[0]} ${rest.trimStart().slice(1)}`;
  let until: string | null = null;
  let count: number | undefined;
  /** In days or months, from when it starts. */
  let lasts: { days: number } | { months: number } | undefined;
  if (repeat) {
    take(`\\b(?:until|till|ending)\\s+(${DATE})\\b`, (m) => (until = dateOf(m[1]!, today)) !== null) ||
      take("\\b(?:for\\s+)?(\\d{1,3})\\s+times\\b", (m) => {
        const n = Number(m[1]);
        if (n < 1) return false;
        count = n;
      }) ||
      take("\\bfor\\s+(\\d{1,2}|a|one|two|three|four|five|six)\\s+(day|week|month)s?\\b", (m) => {
        const n = numberOf(m[1]);
        if (n < 1) return false;
        lasts = m[2]!.toLowerCase() === "month" ? { months: n } : { days: n * (m[2]!.toLowerCase() === "week" ? 7 : 1) };
      });
  }

  // ---- Which day

  let start: Date | null = null;
  take("\\bin\\s+(\\d{1,3}|an?|one|two|three)\\s+(min(?:ute)?|hour|hr)s?\\b", (m) => {
    const minutes = numberOf(m[1]) * (m[2]!.toLowerCase().startsWith("m") ? 1 : HOUR);
    start = new Date(Math.ceil(now.getTime() / 60_000 + minutes) * 60_000);
  });
  let day: string | null = null;
  /** Said by its name, so it can be next week's if today's time for it is over. */
  let named = false;
  let evening = false;
  let part: number | undefined;
  let length: number | undefined;
  let allDays = 0;
  take(`\\b(?:from\\s+|on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|to|until)\\s*(\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH_NAMES})(?:,?\\s+20\\d{2})?)\\b`, (m) => {
    const last = dateOf(m[2]!, today);
    const first = last && `${last.slice(0, 8)}${m[1]!.padStart(2, "0")}`;
    if (!last || !first || !readDate(first) || first >= last) return false;
    [day, allDays] = [first, (Date.parse(last) - Date.parse(first)) / DAY + 1];
  }) ||
    take("\\btonight\\b", () => {
      [day, evening, part] = [today, true, PARTS.evening];
    }) ||
    take("\\bthis\\s+(morning|afternoon|evening)\\b", (m) => {
      [day, evening, part] = [today, m[1]!.toLowerCase() === "evening", PARTS[m[1]!.toLowerCase()]];
    }) ||
    take(`\\b(?:(?:on|this|from|starting|starting\\s+on)\\s+)?(${DATE})\\b(?:\\s+(morning|afternoon|evening|night)\\b)?`, (m) => {
      day = dateOf(m[1]!, today);
      if (!day) return false;
      named = dayNumber(m[1]!) !== undefined;
      const half = m[2]?.toLowerCase();
      if (half) [evening, part] = [half === "evening" || half === "night", PARTS[half === "night" ? "evening" : half]];
    }) ||
    take("\\bin\\s+(\\d{1,3}|a|one|two|three|four|five|six)\\s+(day|week|month)s?\\b", (m) => {
      const n = numberOf(m[1]);
      day = m[2]!.toLowerCase() === "month" ? addMonths(today, n) : addDays(today, n * (m[2]!.toLowerCase() === "week" ? 7 : 1));
    }) ||
    take("\\bnext\\s+week\\b", () => {
      day = addDays(today, 7);
    }) ||
    take("\\bon\\s+the\\s+(\\d{1,2})(?:st|nd|rd|th)\\b", (m) => {
      for (let i = 0; i < 12 && !day; i++) {
        const on = `${addMonths(`${today.slice(0, 7)}-01`, i).slice(0, 8)}${m[1]!.padStart(2, "0")}`;
        if (readDate(on) && on >= today) day = on;
      }
      return day !== null;
    });
  if (part === undefined) take("\\bin\\s+the\\s+(morning|afternoon|evening)\\b", (m) => void ([evening, part] = [m[1]!.toLowerCase() === "evening", PARTS[m[1]!.toLowerCase()]]));

  // ---- For how long. Before the time, so "for 2 hours" isn't two o'clock

  take("\\ball[\\s-]day\\b", () => {
    allDays ||= 1;
  });
  if (!repeat)
    take("\\bfor\\s+(\\d{1,2}|two|three|four|five|six)\\s+days\\b", (m) => {
      const n = numberOf(m[1]);
      if (n < 1) return false;
      allDays = n;
    });
  take("\\b(?:for\\s+)?half\\s+an\\s+hour\\b", () => void (length = 30)) ||
    take("\\b(?:for\\s+)?(?:an?|one)\\s+hour\\s+and\\s+a\\s+half\\b", () => void (length = 90)) ||
    take("\\b(?:for\\s+)?(\\d{1,2}(?:\\.\\d+)?|an?|one|two|three|four)\\s*(?:hours?|hrs?|h)(?:\\s*(?:and\\s+)?(\\d{1,2})\\s*(?:minutes?|mins?|m)?)?\\b(?!\\s*[ap:]\\.?m?\\b)", (m) => {
      const n = Math.round(numberOf(m[1]) * HOUR) + Number(m[2] ?? 0);
      if (n < 1) return false;
      length = n;
    }) ||
    take("\\b(?:for\\s+)?(\\d{1,3})[\\s-]*(?:minutes?|mins?)\\b", (m) => {
      const n = Number(m[1]);
      if (n < 1) return false;
      length = n;
    });

  // ---- At what time

  let from: number | undefined;
  let to: number | undefined;
  const nothing = `(?![\\p{L}\\p{N}:]|[.-]\\d|%)`;
  if (!start)
    take(`(?<![\\p{L}\\p{N}.:/£$€#-])(from\\s+|between\\s+|at\\s+|@\\s*)?(${CLOCK})\\s*(-|–|to|until|till|and)\\s*(${CLOCK})${nothing}`, (m) => {
      const [a, b] = [clock(m[2]!), clock(m[4]!)];
      if (!a || !b || (a.bare && b.bare && !m[1])) return false;
      if (m[3]!.toLowerCase() === "and" && !/^between/iu.test(m[1] ?? "")) return false;
      // "10.30" could be a price or a version, unless something says it's a time.
      if (!m[1] && !a.half && !b.half && !/:/.test(m[2]! + m[4]!)) return false;
      [from, to] = between(a, b, evening);
    }) ||
      take(`(?<![\\p{L}\\p{N}.:/£$€#-])(at\\s+|from\\s+|@\\s*)?(${CLOCK})${nothing}`, (m) => {
        const a = clock(m[2]!);
        if (!a || (!m[1] && !evening && a.bare) || (!m[1] && !a.half && !a.bare && !m[2]!.includes(":"))) return false;
        from = guess(a, evening);
      });
  // "Until 4pm" on its own says when it ends.
  if (from !== undefined && to === undefined && length === undefined)
    take(`\\b(?:until|till)\\s+(${CLOCK})${nothing}`, (m) => {
      const b = clock(m[1]!);
      if (!b) return false;
      to = between({ minutes: from!, bare: false, half: null }, b, evening)[1];
    });

  // ---- Who. Their names stay in the title: "Lunch with Sam" is what it's called

  const found: string[] = [];
  const unsure: string[] = [];
  for (const m of rest.matchAll(/(?:\b(?:with|invite|inviting)\s+|(?<!\S)@)([^\u0000]*)/giu)) {
    let names = ` ${m[1]!.split(/\b(?:about|re|regarding|for|on|at|in|to|from)\b/iu)[0]!.toLowerCase().replace(/[^\p{L}\p{M}'’-]+/gu, " ").trim()} `;
    const has = (name: string) => names.includes(` ${name} `);
    for (const p of [...people].sort((a, b) => b.name.length - a.name.length)) {
      const full = p.name.toLowerCase().replace(/\s+/g, " ").trim();
      if (!full || !has(full)) continue;
      found.push(p.id);
      names = names.replace(` ${full} `, "  ");
    }
    for (const word of new Set(names.trim().split(/\s+/))) {
      const called = people.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === word);
      if (called.length === 1) found.push(called[0]!.id);
      else if (called.length > 1) unsure.push(called[0]!.name.split(/\s+/)[0]!);
    }
  }

  // ---- What's left is what it's called

  const title = rest
    .replace(/(?:\s*(?:\b(?:at|on|from|with|and|for|in|by)\b|[-–,;:@]))+\s*(?=\u0000|$)/giu, " ")
    .replace(/(\u0000\s*)[-–,;:]+/gu, "$1")
    .replace(/(?<!\S)@(?=\p{L})/gu, "")
    .replace(/[\u0000\s]+/gu, " ")
    .trim();

  // ---- When that makes it

  const assumed = { day: !day && !start && !days.length, time: false, length: false };
  const onDays = (d: string): string => {
    if (!days.length) return d;
    let x = d;
    for (let i = 0; i < 7 && !days.includes(weekday(x)); i++) x = addDays(x, 1);
    return x;
  };
  const done = (startsAt: Date, endsAt: Date, allDay: boolean, first: string): ParsedQuickEvent => {
    const stops = until ?? (lasts ? addDays("days" in lasts ? addDays(first, lasts.days) : addMonths(first, lasts.months), -1) : undefined);
    const how: Repeat | null = repeat && { ...repeat, ...(count ? { count } : stops ? { until: stops } : {}), ...(days.length > 1 ? { days } : {}) };
    return { title: title && title[0]!.toUpperCase() + title.slice(1), startsAt, endsAt, allDay, people: [...new Set(found)], guests: [...new Set(guests)], unsure: [...new Set(unsure)], location, repeat: how, assumed };
  };

  if (start) return (assumed.length = length === undefined), done(start, new Date((start as Date).getTime() + (length ?? HOUR) * 60_000), false, dayOf(start, tz));

  if (from === undefined && (allDays || (length === undefined && part === undefined && (day || days.length || repeat)))) {
    const first = onDays(day ?? today);
    assumed.time = !allDays;
    return done(new Date(`${first}T00:00Z`), new Date(`${addDays(first, allDays || 1)}T00:00Z`), true, first);
  }
  if (from === undefined) {
    assumed.time = true;
    from = part ?? (day && day !== today ? 9 * HOUR : (Math.floor(nowMinute / HOUR) + 1) * HOUR);
  }
  const over = from <= nowMinute;
  // A time that has passed today is tomorrow's, or next week's for a day given by its name. One that's said to be today stays.
  let first = onDays(day ?? (over ? addDays(today, 1) : today));
  if (named && first === today && over) first = addDays(first, 7);
  const at = (minutes: number) => fromLocal(`${addDays(first, Math.floor(minutes / 1440))}T${String(Math.floor((minutes % 1440) / HOUR)).padStart(2, "0")}:${String(minutes % HOUR).padStart(2, "0")}`, tz);
  const startsAt = at(from);
  if (to !== undefined) {
    if (to <= from) to += 1440;
    const endsAt = at(to);
    // On the night the clocks go forward both can be the same moment.
    return done(startsAt, endsAt > startsAt ? endsAt : new Date(startsAt.getTime() + (to - from) * 60_000), false, first);
  }
  assumed.length = length === undefined;
  return done(startsAt, new Date(startsAt.getTime() + (length ?? HOUR) * 60_000), false, first);
}
