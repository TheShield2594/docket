import { describe, expect, it } from "vitest";
import { compile, depth, ExpressionSyntaxError, MAX_EXPRESSION_DEPTH, parse, tokenize, type Node } from "../src/logic";

/** Compact S-expression rendering of an AST, for readable assertions. */
function show(node: Node): string {
  switch (node.type) {
    case "literal":
      return JSON.stringify(node.value);
    case "list":
      return `[${node.items.map(show).join(" ")}]`;
    case "ref":
      return node.path.join(".");
    case "unary":
      return `(${node.op} ${show(node.arg)})`;
    case "binary":
    case "logical":
      return `(${node.op} ${show(node.left)} ${show(node.right)})`;
    case "call":
      return `(${node.name}${node.args.map((a) => " " + show(a)).join("")})`;
  }
}

const p = (src: string) => show(parse(src));

function syntaxError(src: string): ExpressionSyntaxError {
  try {
    parse(src);
  } catch (e) {
    if (e instanceof ExpressionSyntaxError) return e;
    throw e;
  }
  throw new Error(`expected "${src}" to fail`);
}

describe("tokenize", () => {
  it("reads numbers, strings, names, keywords, operators and punctuation", () => {
    const tokens = tokenize(`age >= 65.5 and state == "IN" or f(x, 'y') in [1]`);
    expect(tokens.map((t) => `${t.type}:${t.value}`)).toEqual([
      "name:age", "op:>=", "number:65.5", "keyword:and", "name:state", "op:==", "string:IN",
      "keyword:or", "name:f", "punct:(", "name:x", "punct:,", "string:y", "punct:)", "keyword:in",
      "punct:[", "number:1", "punct:]", "eof:",
    ]);
  });

  it("records character positions", () => {
    const [a, op, b] = tokenize("ab  == 3");
    expect([a!.start, a!.end, op!.start, op!.end, b!.start]).toEqual([0, 2, 4, 6, 7]);
  });

  it("reads number forms", () => {
    expect(tokenize("1 2.5 .5 1e3 2E-2 3.").filter((t) => t.type === "number").map((t) => t.num)).toEqual([1, 2.5, 0.5, 1000, 0.02, 3]);
  });

  it("handles string escapes", () => {
    const [t] = tokenize(String.raw`"a\"b\\c\nd\te\'f"`);
    expect(t!.value).toBe("a\"b\\c\nd\te'f");
    expect(tokenize(`'it"s'`)[0]!.value).toBe('it"s');
  });

  it("reads $index as a name", () => {
    expect(tokenize("$index + 1")[0]).toMatchObject({ type: "name", value: "$index" });
  });

  it.each([
    ["a && b", 'Use "and"'],
    ["a || b", 'Use "or"'],
    ["a = 1", 'Use "=="'],
    ["!a", 'Use "not"'],
    ['"abc', "closing quote"],
    [String.raw`"a\q"`, "Unknown escape"],
    ['"a\\', "Unknown escape"],
    ["a # b", 'Unexpected character "#"'],
    ["12abc", 'after a number'],
  ])("rejects %s", (src, message) => {
    expect(() => tokenize(src)).toThrow(message);
  });
});

describe("parse: precedence and associativity", () => {
  it.each([
    ["1 + 2 * 3", "(+ 1 (* 2 3))"],
    ["(1 + 2) * 3", "(* (+ 1 2) 3)"],
    ["10 - 4 - 3", "(- (- 10 4) 3)"],
    ["12 / 3 / 2", "(/ (/ 12 3) 2)"],
    ["7 % 3 * 2", "(* (% 7 3) 2)"],
    ["-a * b", "(* (- a) b)"],
    ["- -a", "(- (- a))"],
    ["a + b < c * d", "(< (+ a b) (* c d))"],
    ["a or b and c", "(or a (and b c))"],
    ["a and b or c and d", "(or (and a b) (and c d))"],
    ["a or b or c", "(or (or a b) c)"],
    ["not a and b", "(and (not a) b)"],
    ["not a == b", "(not (== a b))"],
    ["not not a", "(not (not a))"],
    ["age >= 65 and state == \"IN\"", '(and (>= age 65) (== state "IN"))'],
    ["x in [1, 2, 3]", "(in x [1 2 3])"],
    ["x not in [1, 2,]", "(not in x [1 2])"],
    ["not x in y", "(not (in x y))"],
    ["a + 1 in b", "(in (+ a 1) b)"],
    ["[]", "[]"],
    ["true and false or null", "(or (and true false) null)"],
    ["f()", "(f)"],
    ["sum(dependents.dep_age) / count(dependents)", "(/ (sum dependents.dep_age) (count dependents))"],
    ["if(a > 1, \"big\", 'small')", '(if (> a 1) "big" "small")'],
    ["round(x / y, 2)", "(round (/ x y) 2)"],
    ["a.b.c", "a.b.c"],
    ["$index + 1", "(+ $index 1)"],
  ])("%s → %s", (src, expected) => {
    expect(p(src)).toBe(expected);
  });

  it("records spans covering the whole node", () => {
    const ast = parse("  (a + b) * 2 ");
    expect([ast.start, ast.end]).toEqual([2, 13]);
  });
});

describe("parse: errors", () => {
  it.each([
    ["", "ends too early"],
    ["a +", "ends too early"],
    ["a b", 'Unexpected "b"'],
    ["(a + b", 'Expected ")"'],
    ["[1, 2", '"]" to close the list'],
    ["f(1, 2", '")" to close the function call'],
    ["a < b < c", "can't be chained"],
    ["a == b == c", "can't be chained"],
    ["a in b in c", "can't be chained"],
    ["and a", '"and" needs a value before it'],
    ["a.", 'Expected a field ID after "."'],
    ["a.1", 'Unexpected ".1"'],
    ["a.b(1)", "isn't a function"],
    [")", 'Unexpected ")"'],
    [",", 'Unexpected ","'],
    ["a not b", 'Unexpected "not"'],
  ])("%s", (src, message) => {
    expect(syntaxError(src).message).toContain(message);
  });

  it("points at the offending token", () => {
    const e = syntaxError("age >= 65 state");
    expect([e.start, e.end]).toEqual([10, 15]);
  });

  it("rejects expressions over 1,000 characters", () => {
    expect(syntaxError("a+".repeat(500) + "a").message).toContain("at most 1000 characters");
  });

  it("rejects deep nesting without overflowing the stack", () => {
    expect(syntaxError("(".repeat(400) + "1" + ")".repeat(400)).message).toContain("nested too deeply");
    expect(syntaxError("not ".repeat(200) + "a").message).toContain("nested too deeply");
    expect(syntaxError("-".repeat(300) + "1").message).toContain("nested too deeply");
    expect(syntaxError("f(".repeat(100) + "1" + ")".repeat(100)).message).toContain("nested too deeply");
    expect(syntaxError("[".repeat(100) + "]".repeat(100)).message).toContain("nested too deeply");
  });

  it("rejects long operator chains that would nest too deeply when evaluated", () => {
    expect(syntaxError(Array.from({ length: 40 }, (_, i) => `a${i}`).join(" + ")).message).toContain("nested too deeply");
  });

  it("allows nesting right up to the limit", () => {
    const src = "(".repeat(MAX_EXPRESSION_DEPTH - 1) + "1" + ")".repeat(MAX_EXPRESSION_DEPTH - 1);
    expect(depth(parse(src))).toBe(1);
  });
});

describe("compile", () => {
  it("caches parsed expressions", () => {
    expect(compile("a + 1")).toBe(compile("a + 1"));
  });

  it("caches and rethrows syntax errors", () => {
    expect(() => compile("a +")).toThrow(ExpressionSyntaxError);
    expect(() => compile("a +")).toThrow(ExpressionSyntaxError);
  });
});
