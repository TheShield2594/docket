import { checkPattern } from "../schema/safe-pattern";
import { addToDate, daysBetween, formatDate, parseDate, yearsBetween, type CalendarDate } from "./dates";
import { equals, typeName, type Value } from "./values";

export interface FunctionContext {
  today: string;
  /** Reports a problem with this call and returns `null`, the call's result. */
  fail(message: string): null;
}

interface FunctionDef {
  minArgs: number;
  maxArgs: number;
  /** Arguments are evaluated by the evaluator itself (only `if`). */
  lazy?: boolean;
  /** Arguments that must be literal strings, checked when the form is saved. */
  literalArgs?: number[];
  call(args: Value[], ctx: FunctionContext): Value;
}

const MAX_MATCH_INPUT = 5000;
const regexCache = new Map<string, RegExp>();

function numbersOf(name: string, args: Value[], ctx: FunctionContext): number[] | null {
  const items = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  const out: number[] = [];
  for (const item of items.flat()) {
    if (item === null) continue;
    if (typeof item !== "number") {
      ctx.fail(`${name}() needs numbers, but got ${typeName(item)}.`);
      return null;
    }
    out.push(item);
  }
  return out;
}

function numberArg(name: string, v: Value, ctx: FunctionContext): number | null {
  if (v === null) return null;
  if (typeof v !== "number") return ctx.fail(`${name}() needs a number, but got ${typeName(v)}.`);
  return v;
}

function stringArg(name: string, v: Value, ctx: FunctionContext): string | null {
  if (v === null) return null;
  if (typeof v !== "string") return ctx.fail(`${name}() needs text, but got ${typeName(v)}.`);
  return v;
}

function dateArg(name: string, v: Value, ctx: FunctionContext): CalendarDate | null {
  if (v === null) return null;
  const date = typeof v === "string" ? parseDate(v) : null;
  if (!date) return ctx.fail(`${name}() needs a date (YYYY-MM-DD), but got ${typeof v === "string" ? `"${v}"` : typeName(v)}.`);
  return date;
}

export const FUNCTIONS: Readonly<Record<string, FunctionDef>> = {
  empty: {
    minArgs: 1,
    maxArgs: 1,
    call: ([x]) => x === null || x === "" || (Array.isArray(x) && x.length === 0),
  },
  len: {
    minArgs: 1,
    maxArgs: 1,
    call: ([x], ctx) => {
      if (x === null) return 0;
      if (typeof x === "string" || Array.isArray(x)) return x.length;
      return ctx.fail(`len() needs text or a list, but got ${typeName(x!)}.`);
    },
  },
  count: {
    minArgs: 1,
    maxArgs: 1,
    call: ([x]) => {
      if (x === null) return 0;
      if (Array.isArray(x)) return x.filter((item) => item !== null).length;
      return 1;
    },
  },
  sum: {
    minArgs: 1,
    maxArgs: 100,
    call: (args, ctx) => {
      const nums = numbersOf("sum", args, ctx);
      return nums && nums.reduce((a, b) => a + b, 0);
    },
  },
  min: {
    minArgs: 1,
    maxArgs: 100,
    call: (args, ctx) => {
      const nums = numbersOf("min", args, ctx);
      return nums && nums.length ? Math.min(...nums) : null;
    },
  },
  max: {
    minArgs: 1,
    maxArgs: 100,
    call: (args, ctx) => {
      const nums = numbersOf("max", args, ctx);
      return nums && nums.length ? Math.max(...nums) : null;
    },
  },
  avg: {
    minArgs: 1,
    maxArgs: 100,
    call: (args, ctx) => {
      const nums = numbersOf("avg", args, ctx);
      return nums && nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
    },
  },
  round: {
    minArgs: 1,
    maxArgs: 2,
    call: ([x, digits = 0], ctx) => {
      const n = numberArg("round", x!, ctx);
      const d = numberArg("round", digits, ctx);
      if (n === null || d === null) return null;
      if (!Number.isInteger(d) || d < 0 || d > 10) return ctx.fail("round() can keep 0 to 10 decimal places.");
      // Shift via exponent notation so 1.005 rounds to 1.01, not 1.
      const sign = n < 0 ? -1 : 1;
      return sign * Number(`${Math.round(Number(`${Math.abs(n)}e${d}`))}e-${d}`);
    },
  },
  floor: { minArgs: 1, maxArgs: 1, call: ([x], ctx) => mapNumber("floor", x!, ctx, Math.floor) },
  ceil: { minArgs: 1, maxArgs: 1, call: ([x], ctx) => mapNumber("ceil", x!, ctx, Math.ceil) },
  abs: { minArgs: 1, maxArgs: 1, call: ([x], ctx) => mapNumber("abs", x!, ctx, Math.abs) },
  if: {
    minArgs: 3,
    maxArgs: 3,
    lazy: true,
    call: () => {
      throw new Error("if() is evaluated lazily by the evaluator");
    },
  },
  contains: {
    minArgs: 2,
    maxArgs: 2,
    call: ([haystack, needle], ctx) => {
      if (haystack === null || needle === null) return false;
      if (Array.isArray(haystack)) return haystack.some((item) => equals(item, needle!));
      if (typeof haystack === "string") {
        if (typeof needle !== "string") return ctx.fail(`contains() can only look for text inside text, not ${typeName(needle!)}.`);
        return haystack.includes(needle);
      }
      return ctx.fail(`contains() needs a list or text, but got ${typeName(haystack!)}.`);
    },
  },
  lower: { minArgs: 1, maxArgs: 1, call: ([s], ctx) => stringArg("lower", s!, ctx)?.toLowerCase() ?? null },
  upper: { minArgs: 1, maxArgs: 1, call: ([s], ctx) => stringArg("upper", s!, ctx)?.toUpperCase() ?? null },
  trim: { minArgs: 1, maxArgs: 1, call: ([s], ctx) => stringArg("trim", s!, ctx)?.trim() ?? null },
  today: { minArgs: 0, maxArgs: 0, call: (_args, ctx) => ctx.today },
  years_between: {
    minArgs: 2,
    maxArgs: 2,
    call: ([a, b], ctx) => {
      const from = dateArg("years_between", a!, ctx);
      const to = dateArg("years_between", b!, ctx);
      return from && to ? yearsBetween(from, to) : null;
    },
  },
  days_between: {
    minArgs: 2,
    maxArgs: 2,
    call: ([a, b], ctx) => {
      const from = dateArg("days_between", a!, ctx);
      const to = dateArg("days_between", b!, ctx);
      return from && to ? daysBetween(from, to) : null;
    },
  },
  date_add: {
    minArgs: 3,
    maxArgs: 3,
    call: ([d, n, unit], ctx) => {
      const date = dateArg("date_add", d!, ctx);
      const amount = numberArg("date_add", n!, ctx);
      if (!date || amount === null) return null;
      if (!Number.isInteger(amount)) return ctx.fail("date_add() needs a whole number to add.");
      if (unit !== "days" && unit !== "months" && unit !== "years") {
        return ctx.fail('date_add() unit must be "days", "months" or "years".');
      }
      const result = addToDate(date, amount, unit);
      if (result.y < 1 || result.y > 9999) return ctx.fail("date_add() went outside the years 1–9999.");
      return formatDate(result);
    },
  },
  matches: {
    minArgs: 2,
    maxArgs: 2,
    literalArgs: [1],
    call: ([s, pattern], ctx) => {
      if (s === null) return false;
      if (typeof s !== "string") return ctx.fail(`matches() needs text, but got ${typeName(s!)}.`);
      if (typeof pattern !== "string") return ctx.fail("matches() needs a pattern in quotes.");
      if (s.length > MAX_MATCH_INPUT) return ctx.fail(`matches() only checks text up to ${MAX_MATCH_INPUT} characters.`);
      let re = regexCache.get(pattern);
      if (!re) {
        const check = checkPattern(pattern);
        if (!check.ok) return ctx.fail(check.reason);
        re = new RegExp(pattern, "u");
        regexCache.set(pattern, re);
      }
      return re.test(s);
    },
  },
};

function mapNumber(name: string, x: Value, ctx: FunctionContext, fn: (n: number) => number): Value {
  const n = numberArg(name, x, ctx);
  return n === null ? null : fn(n);
}

export const FUNCTION_NAMES: readonly string[] = Object.keys(FUNCTIONS);

/** Looks up an allow-listed function. Own properties only, so names like "constructor" aren't callable. */
export function getFunction(name: string): FunctionDef | undefined {
  return Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : undefined;
}
