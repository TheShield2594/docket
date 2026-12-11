import { getFunction, type FunctionContext } from "./functions";
import { compile, ExpressionSyntaxError, type Node } from "./parser";
import { equals, isRow, toValue, truthy, typeName, type Value } from "./values";

export interface Diagnostic {
  message: string;
  /** Character offsets of the part of the expression the problem is about. */
  start: number;
  end: number;
}

export interface Environment {
  /**
   * Returns a field's current value as seen from this scope: inside a
   * repeating-group row, the row's own fields first, then top-level fields.
   * Unknown, unanswered and hidden fields return `null` or `undefined`.
   */
  lookup(fieldId: string): unknown;
  /** Zero-based row index when evaluating inside a repeating group. */
  index?: number | null;
  /** Today's date, `YYYY-MM-DD`, in the form's time zone. */
  today: string;
  /** Receives non-fatal problems (type errors, division by zero). The logic tester shows these. */
  report?: (diagnostic: Diagnostic) => void;
}

/**
 * Evaluates a parsed expression. Never throws for runtime problems: they're
 * reported through `env.report` and the failing part evaluates to `null`.
 */
export function evaluate(node: Node, env: Environment): Value {
  switch (node.type) {
    case "literal":
      return node.value;

    case "list":
      return node.items.map((item) => evaluate(item, env));

    case "ref":
      return resolvePath(node.path, env);

    case "unary": {
      const arg = evaluate(node.arg, env);
      if (node.op === "not") return !truthy(arg);
      if (arg === null) return null;
      if (typeof arg !== "number") return fail(env, node, `Can't make ${typeName(arg)} negative.`);
      return -arg;
    }

    case "logical": {
      const left = truthy(evaluate(node.left, env));
      if (node.op === "and" ? !left : left) return left;
      return truthy(evaluate(node.right, env));
    }

    case "binary":
      return evaluateBinary(node, evaluate(node.left, env), evaluate(node.right, env), env);

    case "call": {
      const fn = getFunction(node.name);
      if (!fn) return fail(env, node, `Unknown function "${node.name}".`);
      if (node.args.length < fn.minArgs || node.args.length > fn.maxArgs) {
        return fail(env, node, `${node.name}() takes ${arityText(fn.minArgs, fn.maxArgs)}.`);
      }
      if (fn.lazy) {
        // Only if(): evaluate the condition, then just the chosen branch.
        const [cond, then, otherwise] = node.args as [Node, Node, Node];
        return evaluate(truthy(evaluate(cond, env)) ? then : otherwise, env);
      }
      const args = node.args.map((arg) => evaluate(arg, env));
      const ctx: FunctionContext = { today: env.today, fail: (message) => fail(env, node, message) };
      return finite(fn.call(args, ctx), node, env);
    }
  }
}

/** Parses (with caching) and evaluates. A syntax error is reported and gives `null`. */
export function evaluateSource(src: string, env: Environment): Value {
  let ast: Node;
  try {
    ast = compile(src);
  } catch (e) {
    if (!(e instanceof ExpressionSyntaxError)) throw e;
    env.report?.({ message: e.message, start: e.start, end: e.end });
    return null;
  }
  return evaluate(ast, env);
}

export function arityText(min: number, max: number): string {
  const n = (k: number) => `${k} argument${k === 1 ? "" : "s"}`;
  if (min === max) return min === 0 ? "no arguments" : `exactly ${n(min)}`;
  return `${min} to ${n(max)}`;
}

function resolvePath(path: readonly string[], env: Environment): Value {
  const [head, ...rest] = path as [string, ...string[]];
  let value: Value = head === "$index" ? (env.index ?? null) : toValue(env.lookup(head));
  for (const key of rest) value = project(value, key);
  return value;
}

/** `rows.key` gives the column as a list; `row.key` gives one value. */
function project(value: Value, key: string): Value {
  if (Array.isArray(value)) return value.map((item) => (isRow(item) ? toValue(item[key]) : null));
  if (isRow(value)) return toValue(value[key]);
  return null;
}

function evaluateBinary(node: Extract<Node, { type: "binary" }>, left: Value, right: Value, env: Environment): Value {
  switch (node.op) {
    case "==":
    case "!=": {
      if (left !== null && right !== null && !sameKind(left, right)) {
        report(env, node, `Comparing ${typeName(left)} with ${typeName(right)} is never equal.`);
      }
      const eq = equals(left, right);
      return node.op === "==" ? eq : !eq;
    }

    case "<":
    case "<=":
    case ">":
    case ">=": {
      if (left === null || right === null) return false;
      const bothNumbers = typeof left === "number" && typeof right === "number";
      const bothStrings = typeof left === "string" && typeof right === "string";
      if (!bothNumbers && !bothStrings) {
        report(env, node, `Can't compare ${typeName(left)} with ${typeName(right)}.`);
        return false;
      }
      const a = left as number | string;
      const b = right as number | string;
      switch (node.op) {
        case "<":
          return a < b;
        case "<=":
          return a <= b;
        case ">":
          return a > b;
        default:
          return a >= b;
      }
    }

    case "in":
    case "not in": {
      const found = membership(node, left, right, env);
      return node.op === "in" ? found : !found;
    }

    case "+": {
      if (left === null || right === null) return null;
      if (typeof left === "number" && typeof right === "number") return finite(left + right, node, env);
      const textual = (v: Value) => typeof v === "string" || typeof v === "number";
      if ((typeof left === "string" || typeof right === "string") && textual(left) && textual(right)) {
        return String(left) + String(right);
      }
      return fail(env, node, `Can't add ${typeName(left)} and ${typeName(right)}.`);
    }

    case "-":
    case "*":
    case "/":
    case "%": {
      if (left === null || right === null) return null;
      if (typeof left !== "number" || typeof right !== "number") {
        return fail(env, node, `"${node.op}" needs two numbers, but got ${typeName(left)} and ${typeName(right)}.`);
      }
      if ((node.op === "/" || node.op === "%") && right === 0) return fail(env, node, "Division by zero.");
      const result = node.op === "-" ? left - right : node.op === "*" ? left * right : node.op === "/" ? left / right : left % right;
      return finite(result, node, env);
    }
  }
}

function membership(node: Node, needle: Value, haystack: Value, env: Environment): boolean {
  if (needle === null || haystack === null) return false;
  if (Array.isArray(haystack)) return haystack.some((item) => equals(needle, item));
  if (typeof haystack === "string") {
    if (typeof needle === "string") return haystack.includes(needle);
    report(env, node, `Can't look for ${typeName(needle)} inside text.`);
    return false;
  }
  report(env, node, `"in" needs a list or text on the right, but got ${typeName(haystack)}.`);
  return false;
}

function sameKind(a: Value, b: Value): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b);
  return typeof a === typeof b;
}

function finite(value: Value, node: Node, env: Environment): Value {
  if (typeof value === "number" && !Number.isFinite(value)) return fail(env, node, "The result is too large to represent.");
  return value;
}

function report(env: Environment, node: Node, message: string): void {
  env.report?.({ message, start: node.start, end: node.end });
}

function fail(env: Environment, node: Node, message: string): null {
  report(env, node, message);
  return null;
}
