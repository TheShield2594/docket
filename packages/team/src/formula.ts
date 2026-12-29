/**
 * Fields that are worked out: formulas over a row's own fields, and totals of
 * the rows it's linked to. Nothing here is stored but how to work it out, so a
 * value can't be out of date. A formula can only read and calculate, always ends,
 * and has a kind that's known before it runs. Shared by server and browser.
 */
import { display, each, isComputed, isDay, kindOf, NAME, totalKind, totalsFor, type CellValue, type Kind, type Named, type RowData, type TableField, type Total } from "./table";
import { plainText } from "./text/index";
import { addDays, DAY } from "./time";

/** Says what's wrong, for the person who wrote it. */
export class FormulaError extends Error {}
const fail = (why: string): never => {
  throw new FormulaError(why);
};

/** `thing` is what can only be counted or found empty: links, files and linked rows. */
type Type = Kind | "thing";
type Value = string | number | boolean | undefined;
type Get = (field: string) => Value;
interface Node {
  type: Type;
  run(get: Get): Value;
}
const SAY: Record<Type, string> = { number: "a number", text: "text", date: "a date", checkbox: "yes or no", thing: "links or files" };
export const FORMULA_LENGTH = 1000;
const TEXT = 5000;
const DEPTH = 40;

/** Names are written in square brackets, with a backslash before any bracket in them. Quoted text is skipped over. */
const NAMES = /"(?:[^"]|"")*"|\[((?:\\.|[^\]\\])*)\]/g;
const write = (name: string) => `[${name.replace(/[[\]\\]/g, "\\$&")}]`;

/** From names, as people write them, to IDs, so renaming a field changes nothing. */
export function toIds(text: string, fields: TableField[]): string {
  if (text.length > FORMULA_LENGTH) fail(`A formula can have ${FORMULA_LENGTH.toLocaleString("en-GB")} characters at most.`);
  return text.trim().replace(NAMES, (all, inner: string | undefined) => {
    if (inner === undefined) return all;
    const name = inner.replace(/\\(.)/g, "$1").trim().toLowerCase();
    const id = name === "name" ? NAME : fields.find((f) => f.name.toLowerCase() === name)?.id;
    return id ? `[${id}]` : fail(`There's no field called “${inner.slice(0, 80)}”.`);
  });
}
export function toNames(formula: string, fields: TableField[]): string {
  return formula.replace(NAMES, (all, id: string | undefined) => (id === undefined ? all : write(id === NAME ? "Name" : (fields.find((f) => f.id === id)?.name ?? "a deleted field"))));
}

/** Without what binary fractions leave behind, so 0.1 + 0.2 is 0.3. Whole numbers stay exact. */
const tidy = (n: number): Value => (Number.isSafeInteger(n) ? n || 0 : Number.isFinite(n) ? Number(n.toPrecision(15)) || 0 : undefined);
const words = (v: Value): string => (v === undefined || v === false ? "" : v === true ? "Yes" : String(v));
const daysApart = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / DAY);
function later(day: string, n: number): Value {
  if (Math.abs(n) > 4_000_000) return undefined;
  const to = addDays(day, Math.trunc(n));
  return isDay(to) ? to : undefined;
}

interface Fn {
  /** How it's written, for the help. */
  use: string;
  does: string;
  make(args: Node[]): Node;
}
const want = (n: Node, type: Type, fn: string): Node => (n.type === type ? n : fail(`${fn} needs ${SAY[type]}, but was given ${SAY[n.type]}.`));
const known = (n: Node): Node => (n.type === "thing" ? fail("Links, files, linked rows and values from them can only be used in count() and empty().") : n);
const count = (args: Node[], least: number, most: number, fn: string) => (args.length < least || args.length > most ? fail(`${fn} takes ${least === most ? least : most === Infinity ? `at least ${least}` : `${least} to ${most}`} ${most === 1 ? "thing" : "things"}, but was given ${args.length}.`) : undefined);
const fn = (use: string, does: string, takes: Type[], type: Type, run: (...v: never[]) => Value, optional = 0): Fn => ({
  use,
  does,
  make(args) {
    const name = `${use.split("(")[0]}()`;
    count(args, takes.length - optional, takes.length, name);
    args.forEach((a, i) => want(a, takes[i]!, name));
    return {
      type,
      // Anything worked out from something empty is empty.
      run(get) {
        const v = args.map((a) => a.run(get));
        return v.includes(undefined) ? undefined : run(...(v as never[]));
      },
    };
  },
});
const logic = (use: string, does: string, run: (args: Node[], get: Get) => boolean, most = Infinity): Fn => ({
  use,
  does,
  make(args) {
    const name = `${use.split("(")[0]}()`;
    count(args, 1, most, name);
    args.forEach((a) => want(a, "checkbox", name));
    return { type: "checkbox", run: (get) => run(args, get) };
  },
});
const extreme = (name: "min" | "max", does: string): Fn => ({
  use: `${name}(a, b, …)`,
  does,
  make(args) {
    count(args, 1, Infinity, `${name}()`);
    const type = args[0]!.type === "date" ? "date" : "number";
    args.forEach((a) => want(a, type, `${name}()`));
    return {
      type,
      run(get) {
        const all = args.map((a) => a.run(get)).filter((v) => v !== undefined) as (number | string)[];
        return all.length ? all.reduce((x, y) => ((name === "min" ? y < x : y > x) ? y : x)) : undefined;
      },
    };
  },
});

export const FUNCTIONS: Record<string, Fn> = {
  if: {
    use: "if(condition, then, otherwise)",
    does: "One or the other. Without the last, it's empty.",
    make(args) {
      count(args, 2, 3, "if()");
      const [when, then, other] = args as [Node, Node, Node?];
      want(when, "checkbox", "if()");
      known(then);
      if (other && other.type !== then.type) fail(`Both answers of if() have to be the same kind, not ${SAY[then.type]} and ${SAY[other.type]}.`);
      return { type: then.type, run: (get) => (when.run(get) === true ? then.run(get) : other?.run(get)) };
    },
  },
  and: logic("and(a, b, …)", "Whether all are so", (args, get) => args.every((a) => a.run(get) === true)),
  or: logic("or(a, b, …)", "Whether any is so", (args, get) => args.some((a) => a.run(get) === true)),
  not: logic("not(a)", "The opposite", (args, get) => args[0]!.run(get) !== true, 1),
  empty: {
    use: "empty([Field])",
    does: "Whether there's nothing in it",
    make(args) {
      count(args, 1, 1, "empty()");
      const [a] = args as [Node];
      return { type: "checkbox", run: (get) => [undefined, "", false].includes(a.run(get) as never) || (a.type === "thing" && a.run(get) === 0) };
    },
  },
  count: {
    use: "count([Field])",
    does: "How many links, files or linked rows",
    make(args) {
      count(args, 1, 1, "count()");
      const [a] = args as [Node];
      want(a, "thing", "count()");
      return { type: "number", run: (get) => a.run(get) ?? 0 };
    },
  },
  round: fn("round(number, places)", "Rounded. Without places, to a whole number", ["number", "number"], "number", (n: number, p = 0) => {
    const at = 10 ** Math.min(10, Math.max(0, Math.trunc(p)));
    if (Number.isSafeInteger(n)) return n;
    // Away from zero at a half, and on the number as it's written, not as it's kept.
    return tidy((Math.sign(n) * Math.round(Number((Math.abs(n) * at).toPrecision(15)))) / at);
  }, 1),
  floor: fn("floor(number)", "Rounded down", ["number"], "number", (n: number) => tidy(Math.floor(n))),
  ceil: fn("ceil(number)", "Rounded up", ["number"], "number", (n: number) => tidy(Math.ceil(n))),
  abs: fn("abs(number)", "Without its minus sign", ["number"], "number", (n: number) => Math.abs(n)),
  min: extreme("min", "The smallest number or first date, leaving out empty ones"),
  max: extreme("max", "The largest number or last date, leaving out empty ones"),
  number: fn("number(text)", "Text read as a number", ["text"], "number", (t: string) => (/^\s*[+-]?(\d+(\.\d*)?|\.\d+)\s*$/.test(t) ? tidy(Number(t)) : undefined)),
  length: fn("length(text)", "How many characters", ["text"], "number", (t: string) => [...t].length),
  lower: fn("lower(text)", "In small letters", ["text"], "text", (t: string) => t.toLowerCase()),
  upper: fn("upper(text)", "In capitals", ["text"], "text", (t: string) => t.toUpperCase()),
  contains: fn("contains(text, part)", "Whether the text has that in it", ["text", "text"], "checkbox", (t: string, part: string) => t.toLowerCase().includes(part.toLowerCase())),
  date: fn('date("2026-12-31")', "A date", ["text"], "date", (t: string) => (isDay(t.trim()) ? t.trim() : undefined)),
  today: { use: "today()", does: "Today's date", make: (args) => (count(args, 0, 0, "today()"), { type: "date", run: (get) => get(TODAY) }) },
  days: fn("days(from, to)", "How many days between two dates", ["date", "date"], "number", (a: string, b: string) => daysApart(b, a)),
  year: fn("year(date)", "Its year", ["date"], "number", (d: string) => Number(d.slice(0, 4))),
  month: fn("month(date)", "Its month, 1 to 12", ["date"], "number", (d: string) => Number(d.slice(5, 7))),
  day: fn("day(date)", "Its day of the month", ["date"], "number", (d: string) => Number(d.slice(8))),
};
const TODAY = "today()";

const TOKEN = /\s*(?:(\d+(?:\.\d*)?|\.\d+)|"((?:[^"]|"")*)"|\[((?:\\.|[^\]\\])*)\]|([a-z]+)|(<=|>=|<>|!=|[-+*/&=<>(),]))/iy;
interface Token {
  number?: number;
  text?: string;
  field?: string;
  word?: string;
  op?: string;
}
function tokens(source: string): Token[] {
  const out: Token[] = [];
  const end = source.trimEnd().length;
  for (let at = 0; at < end; at = TOKEN.lastIndex) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(source);
    if (!m) return fail(`“${source.slice(at).trim().slice(0, 20)}” doesn't make sense here. Put field names in [brackets] and text in "quotes".`);
    out.push(m[1] !== undefined ? { number: Number(m[1]) } : m[2] !== undefined ? { text: m[2].replaceAll('""', '"') } : m[3] !== undefined ? { field: m[3] } : m[4] !== undefined ? { word: m[4].toLowerCase() } : { op: m[5]! });
  }
  return out;
}

/** Reads a formula and checks that its kinds fit together. `typeOf` says what a field holds, or fails. */
export function compile(source: string, typeOf: (field: string) => Type): Node & { type: Kind } {
  const all = tokens(source);
  if (!all.length) fail("Write a formula, such as [Price] * [Amount].");
  let at = 0;
  let depth = 0;
  const op = (...ops: string[]): string | undefined => (all[at]?.op && ops.includes(all[at]!.op!) ? all[at++]!.op : undefined);
  const name = (t: Token | undefined) => (!t ? "the end" : `“${t.op ?? t.word ?? t.text ?? t.number ?? "a field"}”`);

  function compare(): Node {
    if (++depth > DEPTH) fail("That formula has too many brackets inside each other.");
    let left = joined();
    for (let o; (o = op("<=", ">=", "<>", "!=", "=", "<", ">")); ) {
      const [a, b, how] = [known(left), known(joined()), o];
      if (a.type !== b.type) fail(`${SAY[a.type]} can't be compared with ${SAY[b.type]}.`.replace(/^./, (c) => c.toUpperCase()));
      if (a.type === "checkbox" && !["=", "<>", "!="].includes(how)) fail("Yes and no can't be larger or smaller than each other.");
      const read = (n: Node, get: Get) => {
        const v = n.run(get);
        return n.type === "checkbox" ? v === true : n.type === "text" ? String(v ?? "").toLowerCase() : v;
      };
      left = {
        type: "checkbox",
        run(get) {
          const [x, y] = [read(a, get), read(b, get)];
          if (how === "=") return x === y;
          if (how === "<>" || how === "!=") return x !== y;
          if (x === undefined || y === undefined) return false;
          return how === "<" ? x < y : how === ">" ? x > y : how === "<=" ? x <= y : x >= y;
        },
      };
    }
    depth--;
    return left;
  }
  function joined(): Node {
    let left = added();
    while (op("&")) {
      const [a, b] = [known(left), known(added())];
      left = { type: "text", run: (get) => (words(a.run(get)) + words(b.run(get))).slice(0, TEXT) };
    }
    return left;
  }
  const sum = (a: Node, b: Node, how: string): Node => {
    const both = (type: Kind, run: (x: never, y: never) => Value): Node => ({
      type,
      run(get) {
        const [x, y] = [a.run(get), b.run(get)];
        return x === undefined || y === undefined ? undefined : run(x as never, y as never);
      },
    });
    if (a.type === "date" && b.type === "number" && (how === "+" || how === "-")) return both("date", (d: string, n: number) => later(d, how === "+" ? n : -n));
    if (a.type === "date" && b.type === "date" && how === "-") return both("number", (x: string, y: string) => daysApart(x, y));
    if (a.type === "text" || b.type === "text") fail(how === "+" ? "Use & to join text, not +." : `“${how}” works on numbers, not on text.`);
    if (a.type !== "number" || b.type !== "number") fail(`“${how}” can't be used on ${SAY[a.type]} and ${SAY[b.type]}.`);
    return both("number", (x: number, y: number) => tidy(how === "+" ? x + y : how === "-" ? x - y : how === "*" ? x * y : x / y));
  };
  function added(): Node {
    let left = times();
    for (let o; (o = op("+", "-")); ) left = sum(left, times(), o);
    return left;
  }
  function times(): Node {
    let left = signed();
    for (let o; (o = op("*", "/")); ) left = sum(left, signed(), o);
    return left;
  }
  function signed(): Node {
    let minus = false;
    while (op("-")) minus = !minus;
    const n = single();
    return minus ? sum({ type: "number", run: () => 0 }, want(n, "number", "A minus sign"), "-") : n;
  }
  function single(): Node {
    const t = all[at++];
    if (t?.number !== undefined) return { type: "number", run: () => tidy(t.number!) };
    if (t?.text !== undefined) return { type: "text", run: () => t.text };
    if (t?.field !== undefined) return { type: typeOf(t.field), run: (get) => get(t.field!) };
    if (t?.op === "(") {
      const inner = compare();
      if (!op(")")) fail(`A bracket is never closed: expected “)”, not ${name(all[at])}.`);
      return inner;
    }
    if (t?.word) {
      if (t.word === "true" || t.word === "false") return { type: "checkbox", run: () => t.word === "true" };
      const f = Object.hasOwn(FUNCTIONS, t.word) ? FUNCTIONS[t.word]! : fail(`There's no function called ${t.word}(). Put field names in [brackets].`);
      if (!op("(")) fail(`Write ${f.use}.`);
      const args: Node[] = [];
      if (!op(")"))
        do args.push(compare());
        while (op(",") || (!op(")") && fail(`Expected a comma or “)” in ${t.word}(), not ${name(all[at])}.`)));
      return f.make(args);
    }
    return fail(t ? `${name(t)} can't be there.` : "The formula stops too soon.");
  }

  const root = known(compare());
  if (at < all.length) fail(`${name(all[at])} can't be there.`);
  return root as Node & { type: Kind };
}

const typeOfField = (f: TableField): Type => {
  const kind = kindOf(f);
  return kind === "number" || kind === "date" || kind === "checkbox" ? kind : kind === "link" || kind === "files" || kind === "rows" || kind === "lookup" ? "thing" : "text";
};
const CIRCLE = "It goes round in a circle: fields that use each other's result.";

export interface Prepared {
  /** With what each worked-out field gives, or why it can't. */
  fields: TableField[];
  /** The linked fields whose rows have to be read for `fill`. */
  needs: string[];
  /** A row with those filled in. Its linked rows are in it already. */
  fill<R extends Named>(row: R, o: { today: string; /** Where the person is, for when a row was added. */ tz?: string | undefined; person(id: string): string; linked(pointer: string): Named | undefined }): R;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
/** A moment as "2026-12-31 09:30:00" where the person is, which sorts and filters like a date. */
export function momentIn(at: Date, tz = "UTC"): string {
  if (!clocks.has(tz)) clocks.set(tz, new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short", timeStyle: "medium" }));
  return clocks.get(tz)!.format(at);
}

/** One value made of all of these, from a field of this kind. Empty ones are undefined, and count for "percent ticked". */
export function addUp(how: Total, all: (CellValue | undefined)[], source: TableField, person: (id: string) => string): Value {
  const some = all.filter((v): v is CellValue => v !== undefined);
  const numbers = some as number[];
  const days = numbers.length && typeof some[0] === "string" ? (some as string[]).map((d) => d.slice(0, 10)).sort() : [];
  const add = () => numbers.reduce((a, b) => a + b, 0);
  const each1 = (v: CellValue) => (source.type === "text" ? plainText(String(v), 200) : display(v, source, { person, link: () => undefined }));
  const value: Record<typeof how, () => Value> = {
    count: () => all.length,
    filled: () => some.length,
    ticked: () => some.length,
    percent: () => (all.length ? tidy(Math.round((some.length / all.length) * 100)) : undefined),
    sum: () => (some.length ? tidy(add()) : undefined),
    average: () => (some.length ? tidy(add() / some.length) : undefined),
    min: () => (some.length ? numbers.reduce((a, b) => Math.min(a, b)) : undefined),
    max: () => (some.length ? numbers.reduce((a, b) => Math.max(a, b)) : undefined),
    earliest: () => days[0],
    latest: () => days.at(-1),
    list: () => [...new Set(some.flatMap((v) => (source.type === "choices" ? each(v).map((x) => each1([x])) : each1(v))).filter(Boolean))].join(", ").slice(0, TEXT),
  };
  return value[how]();
}

/**
 * Gets a database's fields ready to be worked out. `targets` has the fields of the
 * databases its rows are linked to. Without it, as when it's one of those itself,
 * nothing may use linked rows, which is what keeps totals from going round.
 */
export function prepare(fields: TableField[], targets: Map<string, TableField[]> | null): Prepared {
  const done = new Map<string, TableField>();
  const doing = new Set<string>();
  const steps: ((data: RowData, name: string, o: Parameters<Prepared["fill"]>[1], row: Named) => void)[] = [];
  const needs = new Set<string>();
  const others = new Map<string, Prepared>();
  const put = (data: RowData, id: string, v: Value) => {
    if (v !== undefined && v !== false && v !== "") data[id] = v;
    else delete data[id];
  };

  function formula(f: TableField): Kind {
    const node = compile(f.formula ?? "", (id) => {
      if (id === NAME) return "text";
      const raw = fields.find((x) => x.id === id);
      if (!raw) return fail("It uses a field that has been deleted.");
      if (raw.type === "rows" && !targets) return fail("It uses linked rows.");
      const x = visit(raw);
      return x.broken ? fail(x.broken === CIRCLE ? CIRCLE : `It uses “${x.name}”, which has a problem.`) : typeOfField(x);
    });
    steps.push((data, name, o) =>
      put(
        data,
        f.id,
        node.run((id) => {
          if (id === TODAY) return o.today;
          if (id === NAME) return plainText(name, TEXT) || undefined;
          const x = done.get(id) ?? fields.find((y) => y.id === id)!;
          const v = data[id];
          switch (typeOfField(x)) {
            case "thing":
              return each(v).length;
            case "checkbox":
              return v === true;
            case "text":
              return v === undefined ? undefined : x.type === "text" ? plainText(String(v), TEXT) : display(v, x, { person: o.person, link: () => undefined });
            case "date":
              return v === undefined ? undefined : String(v).slice(0, 10);
            default:
              return v as Value;
          }
        }),
      ),
    );
    return node.type;
  }

  /** The database a field's linked rows are in, ready to be worked out itself, and one of its fields. */
  function there(via: string, of: string | undefined, does: string): { other: Prepared; source: TableField } {
    const link = fields.find((x) => x.id === via && x.type === "rows");
    if (!link) return fail("The field with its linked rows has been deleted.");
    if (!targets) return fail("It uses linked rows.");
    const own = targets.get(link.relation!.database);
    if (!own) return fail(`The database it ${does} is gone.`);
    const other = others.get(link.relation!.database) ?? prepare(own, null);
    others.set(link.relation!.database, other);
    const source = of === NAME ? ({ id: NAME, name: "Name", type: "text" } satisfies TableField) : other.fields.find((x) => x.id === of);
    if (!source) return fail(`The field it ${does} has been deleted.`);
    if (source.broken || source.type === "total" || source.type === "lookup" || source.type === "rows") return fail(`“${source.name}” there has a problem, or uses linked rows itself.`);
    return { other, source };
  }
  /** What the linked rows have in a field, those with nothing left out as undefined. */
  const valuesOf = (rows: Named[], { other, source }: ReturnType<typeof there>, o: Parameters<Prepared["fill"]>[1]): (CellValue | undefined)[] =>
    rows.map((r) => (source.id === NAME ? r.name || undefined : isComputed(source.type) ? other.fill(r, o).data[source.id] : r.data[source.id]));

  function lookup(f: TableField): TableField {
    const { via, of } = f.lookup ?? fail("Choose what it shows.");
    const from = there(via, of, "shows");
    needs.add(via);
    steps.push((data, _name, o) => {
      const all = valuesOf(each(data[via]).flatMap((p) => o.linked(p) ?? []), from, o).flatMap((v) => (v === undefined ? [] : each(v)));
      if (all.length) data[f.id] = all;
      else delete data[f.id];
    });
    return { ...f, source: from.source };
  }
  /** What's known about a row besides what's in it. */
  function fact(f: TableField): TableField {
    steps.push((data, _name, o, r) => {
      const v: Partial<Record<TableField["type"], Value>> = { serial: r.number, creator: r.createdBy, editor: r.updatedBy ?? undefined };
      const at = f.type === "created" ? r.createdAt : f.type === "edited" ? r.updatedAt : undefined;
      put(data, f.id, at ? momentIn(at, o.tz) : v[f.type]);
    });
    return f;
  }

  function total(f: TableField): Kind {
    const { via, of, how } = f.total ?? fail("Choose what it adds up.");
    if (how === "count") {
      if (!fields.some((x) => x.id === via && x.type === "rows")) return fail("The field with its linked rows has been deleted.");
      if (!targets) return fail("It uses linked rows.");
      steps.push((data) => void (data[f.id] = each(data[via]).length));
      return "number";
    }
    const from = there(via, of, "adds up");
    const { source } = from;
    if (!totalsFor(source).includes(how)) return fail(`“${source.name}” there has become another kind of field.`);
    needs.add(via);
    steps.push((data, _name, o) => {
      const rows = each(data[via]).flatMap((p) => o.linked(p) ?? []);
      put(data, f.id, addUp(how, valuesOf(rows, from, o), source, o.person));
    });
    return totalKind(how);
  }

  /** How a total of formatted numbers is shown. */
  function like({ via, of }: NonNullable<TableField["total"]>): Pick<TableField, "format"> {
    const { format } = there(via, of, "adds up").source;
    return format ? { format } : {};
  }

  function visit(f: TableField): TableField {
    const known = done.get(f.id);
    if (known) return known;
    if (!isComputed(f.type)) {
      done.set(f.id, f);
      return f;
    }
    if (doing.has(f.id)) return { ...f, broken: CIRCLE };
    doing.add(f.id);
    let out: TableField;
    try {
      out = f.type === "lookup" ? lookup(f) : f.type === "formula" || f.type === "total" ? { ...f, result: f.type === "formula" ? formula(f) : total(f) } : fact(f);
      // Money added up is still money.
      if (f.total && ["sum", "average", "min", "max"].includes(f.total.how)) out = { ...out, ...like(f.total) };
    } catch (e) {
      if (!(e instanceof FormulaError)) throw e;
      out = { ...f, broken: e.message };
    }
    doing.delete(f.id);
    done.set(f.id, out);
    return out;
  }

  const ready = fields.map(visit);
  return {
    fields: ready,
    needs: [...needs],
    fill(row, o) {
      if (!steps.length) return row;
      const data = { ...row.data };
      for (const step of steps) step(data, row.name, o, row);
      return { ...row, data };
    },
  };
}
