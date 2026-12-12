/**
 * Tokenizer and parser for Docket's expression language.
 *
 * The grammar, lowest precedence first:
 *
 *   expr        := or
 *   or          := and ("or" and)*
 *   and         := not ("and" not)*
 *   not         := "not" not | comparison
 *   comparison  := additive (compOp additive)?        compOp: == != < <= > >= in, not in
 *   additive    := multiplicative (("+" | "-") multiplicative)*
 *   multiplicative := unary (("*" | "/" | "%") unary)*
 *   unary       := "-" unary | primary
 *   primary     := number | string | true | false | null | list | "(" expr ")" | call | ref
 *   list        := "[" (expr ("," expr)* ","?)? "]"
 *   call        := name "(" (expr ("," expr)*)? ")"
 *   ref         := name ("." name)*
 *
 * Comparisons don't chain (`a < b < c` is an error), so `and` is always explicit.
 */

export const MAX_EXPRESSION_LENGTH = 1000;
export const MAX_EXPRESSION_DEPTH = 32;

export class ExpressionSyntaxError extends Error {
  constructor(
    message: string,
    readonly start: number,
    readonly end: number,
  ) {
    super(message);
    this.name = "ExpressionSyntaxError";
  }
}

// ---------------------------------------------------------------- tokens

type TokenType = "number" | "string" | "name" | "keyword" | "op" | "punct" | "eof";

interface Token {
  type: TokenType;
  value: string;
  start: number;
  end: number;
  num?: number;
}

const KEYWORDS = new Set(["and", "or", "not", "in", "true", "false", "null"]);
const TWO_CHAR_OPS = new Set(["==", "!=", "<=", ">="]);
const ONE_CHAR_OPS = new Set(["<", ">", "+", "-", "*", "/", "%"]);
const PUNCT = new Set(["(", ")", "[", "]", ",", "."]);

const MISTAKES: Record<string, string> = {
  "&&": 'Use "and" instead of "&&".',
  "||": 'Use "or" instead of "||".',
  "=": 'Use "==" to compare values.',
  "!": 'Use "not" instead of "!".',
};

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const start = i;

    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      i += m[0].length;
      if (/[A-Za-z_$]/.test(src[i] ?? "")) {
        throw new ExpressionSyntaxError(`Unexpected "${src[i]}" after a number.`, i, i + 1);
      }
      tokens.push({ type: "number", value: m[0], num: Number(m[0]), start, end: i });
      continue;
    }

    if (ch === '"' || ch === "'") {
      let value = "";
      i++;
      for (;;) {
        if (i >= src.length) throw new ExpressionSyntaxError("This text is missing its closing quote.", start, src.length);
        const c = src[i]!;
        if (c === ch) {
          i++;
          break;
        }
        if (c === "\\") {
          const next = src[i + 1];
          const escapes: Record<string, string> = { n: "\n", t: "\t", "\\": "\\", '"': '"', "'": "'" };
          if (next === undefined || !(next in escapes)) {
            throw new ExpressionSyntaxError("Unknown escape in text. Use \\\", \\', \\\\, \\n or \\t.", i, i + 2);
          }
          value += escapes[next];
          i += 2;
          continue;
        }
        value += c;
        i++;
      }
      tokens.push({ type: "string", value, start, end: i });
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_]*/.exec(src.slice(i))!;
      i += m[0].length;
      tokens.push({ type: KEYWORDS.has(m[0]) ? "keyword" : "name", value: m[0], start, end: i });
      continue;
    }

    const two = src.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      tokens.push({ type: "op", value: two, start, end: i + 2 });
      i += 2;
      continue;
    }
    if (two in MISTAKES) throw new ExpressionSyntaxError(MISTAKES[two]!, i, i + 2);
    if (ONE_CHAR_OPS.has(ch)) {
      tokens.push({ type: "op", value: ch, start, end: i + 1 });
      i++;
      continue;
    }
    if (PUNCT.has(ch)) {
      tokens.push({ type: "punct", value: ch, start, end: i + 1 });
      i++;
      continue;
    }
    if (ch in MISTAKES) throw new ExpressionSyntaxError(MISTAKES[ch]!, i, i + 1);
    throw new ExpressionSyntaxError(`Unexpected character "${ch}".`, i, i + 1);
  }
  tokens.push({ type: "eof", value: "", start: src.length, end: src.length });
  return tokens;
}

// ---------------------------------------------------------------- AST

export type BinaryOp = "+" | "-" | "*" | "/" | "%" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "not in";

interface Span {
  start: number;
  end: number;
}

export type Node =
  | ({ type: "literal"; value: null | boolean | number | string } & Span)
  | ({ type: "list"; items: Node[] } & Span)
  | ({ type: "ref"; path: string[] } & Span)
  | ({ type: "unary"; op: "-" | "not"; arg: Node } & Span)
  | ({ type: "binary"; op: BinaryOp; left: Node; right: Node } & Span)
  | ({ type: "logical"; op: "and" | "or"; left: Node; right: Node } & Span)
  | ({ type: "call"; name: string; args: Node[] } & Span);

// ---------------------------------------------------------------- parser

const COMPARISON_OPS = new Set(["==", "!=", "<", "<=", ">", ">="]);

class Parser {
  private pos = 0;
  private nesting = 0;
  constructor(private readonly tokens: Token[]) {}

  /** Bounds recursion while parsing, so deeply nested input fails cleanly instead of overflowing the stack. */
  private nested<T>(at: Token, fn: () => T): T {
    if (++this.nesting > MAX_EXPRESSION_DEPTH) {
      throw new ExpressionSyntaxError(`This expression is nested too deeply (more than ${MAX_EXPRESSION_DEPTH} levels).`, at.start, at.end);
    }
    try {
      return fn();
    } finally {
      this.nesting--;
    }
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }
  private next(): Token {
    const t = this.peek();
    if (t.type !== "eof") this.pos++;
    return t;
  }
  private is(type: TokenType, value?: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.type === type && (value === undefined || t.value === value);
  }
  private expect(type: TokenType, value: string, what: string): Token {
    if (!this.is(type, value)) {
      const t = this.peek();
      throw new ExpressionSyntaxError(`Expected ${what}${t.type === "eof" ? " before the end" : ` but found "${t.value}"`}.`, t.start, t.end);
    }
    return this.next();
  }

  parseExpression(): Node {
    const node = this.parseOr();
    const t = this.peek();
    if (t.type !== "eof") {
      throw new ExpressionSyntaxError(`Unexpected "${t.value}". Did you miss "and", "or" or an operator?`, t.start, t.end);
    }
    return node;
  }

  private parseOr(): Node {
    let left = this.parseAnd();
    while (this.is("keyword", "or")) {
      this.next();
      const right = this.parseAnd();
      left = { type: "logical", op: "or", left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private parseAnd(): Node {
    let left = this.parseNot();
    while (this.is("keyword", "and")) {
      this.next();
      const right = this.parseNot();
      left = { type: "logical", op: "and", left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private parseNot(): Node {
    if (this.is("keyword", "not")) {
      const t = this.next();
      const arg = this.nested(t, () => this.parseNot());
      return { type: "unary", op: "not", arg, start: t.start, end: arg.end };
    }
    return this.parseComparison();
  }

  private readComparisonOp(): BinaryOp | null {
    const t = this.peek();
    if (t.type === "op" && COMPARISON_OPS.has(t.value)) {
      this.next();
      return t.value as BinaryOp;
    }
    if (this.is("keyword", "in")) {
      this.next();
      return "in";
    }
    if (this.is("keyword", "not") && this.is("keyword", "in", 1)) {
      this.next();
      this.next();
      return "not in";
    }
    return null;
  }

  private parseComparison(): Node {
    const left = this.parseAdditive();
    const op = this.readComparisonOp();
    if (!op) return left;
    const right = this.parseAdditive();
    const after = this.peek();
    if (this.readComparisonOp()) {
      throw new ExpressionSyntaxError('Comparisons can\'t be chained. Join them with "and", e.g. a < b and b < c.', after.start, after.end);
    }
    return { type: "binary", op, left, right, start: left.start, end: right.end };
  }

  private parseAdditive(): Node {
    let left = this.parseMultiplicative();
    while (this.is("op", "+") || this.is("op", "-")) {
      const op = this.next().value as "+" | "-";
      const right = this.parseMultiplicative();
      left = { type: "binary", op, left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private parseMultiplicative(): Node {
    let left = this.parseUnary();
    while (this.is("op", "*") || this.is("op", "/") || this.is("op", "%")) {
      const op = this.next().value as "*" | "/" | "%";
      const right = this.parseUnary();
      left = { type: "binary", op, left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private parseUnary(): Node {
    if (this.is("op", "-")) {
      const t = this.next();
      const arg = this.nested(t, () => this.parseUnary());
      return { type: "unary", op: "-", arg, start: t.start, end: arg.end };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Node {
    const t = this.peek();
    switch (t.type) {
      case "number":
        this.next();
        return { type: "literal", value: t.num!, start: t.start, end: t.end };
      case "string":
        this.next();
        return { type: "literal", value: t.value, start: t.start, end: t.end };
      case "keyword":
        if (t.value === "true" || t.value === "false") {
          this.next();
          return { type: "literal", value: t.value === "true", start: t.start, end: t.end };
        }
        if (t.value === "null") {
          this.next();
          return { type: "literal", value: null, start: t.start, end: t.end };
        }
        throw new ExpressionSyntaxError(`"${t.value}" needs a value before it.`, t.start, t.end);
      case "name":
        return this.parseNameOrCall();
      case "punct":
        if (t.value === "(") {
          this.next();
          const inner = this.nested(t, () => this.parseOr());
          const close = this.expect("punct", ")", '")"');
          return { ...inner, start: t.start, end: close.end };
        }
        if (t.value === "[") return this.nested(t, () => this.parseList());
        break;
      case "eof":
        throw new ExpressionSyntaxError("The expression ends too early.", t.start, t.end);
    }
    throw new ExpressionSyntaxError(`Unexpected "${t.value}".`, t.start, t.end);
  }

  private parseList(): Node {
    const open = this.next();
    const items: Node[] = [];
    while (!this.is("punct", "]")) {
      items.push(this.parseOr());
      if (!this.is("punct", ",")) break;
      this.next();
    }
    const close = this.expect("punct", "]", '"]" to close the list');
    return { type: "list", items, start: open.start, end: close.end };
  }

  private parseCall(name: Token): Node {
    this.next(); // "("
    const args: Node[] = [];
    if (!this.is("punct", ")")) {
      for (;;) {
        args.push(this.parseOr());
        if (!this.is("punct", ",")) break;
        this.next();
      }
    }
    const close = this.expect("punct", ")", '")" to close the function call');
    return { type: "call", name: name.value, args, start: name.start, end: close.end };
  }

  private parseNameOrCall(): Node {
    const first = this.next();
    if (this.is("punct", "(")) return this.nested(first, () => this.parseCall(first));
    const path = [first.value];
    let end = first.end;
    while (this.is("punct", ".")) {
      this.next();
      const part = this.peek();
      if (part.type !== "name") throw new ExpressionSyntaxError('Expected a field ID after ".".', part.start, part.end);
      this.next();
      path.push(part.value);
      end = part.end;
    }
    if (this.is("punct", "(")) {
      const t = this.peek();
      throw new ExpressionSyntaxError(`"${path.join(".")}" isn't a function.`, t.start, t.end);
    }
    return { type: "ref", path, start: first.start, end };
  }
}

export function depth(node: Node): number {
  switch (node.type) {
    case "literal":
    case "ref":
      return 1;
    case "list":
      return 1 + Math.max(0, ...node.items.map(depth));
    case "call":
      return 1 + Math.max(0, ...node.args.map(depth));
    case "unary":
      return 1 + depth(node.arg);
    case "binary":
    case "logical":
      return 1 + Math.max(depth(node.left), depth(node.right));
  }
}

/** Parses an expression into an AST. Throws `ExpressionSyntaxError` with a position on failure. */
export function parse(src: string): Node {
  if (src.length > MAX_EXPRESSION_LENGTH) {
    throw new ExpressionSyntaxError(`Expressions can be at most ${MAX_EXPRESSION_LENGTH} characters.`, MAX_EXPRESSION_LENGTH, src.length);
  }
  const ast = new Parser(tokenize(src)).parseExpression();
  if (depth(ast) > MAX_EXPRESSION_DEPTH) {
    throw new ExpressionSyntaxError(`This expression is nested too deeply (more than ${MAX_EXPRESSION_DEPTH} levels).`, 0, src.length);
  }
  return ast;
}

const cache = new Map<string, Node | ExpressionSyntaxError>();
const CACHE_LIMIT = 2000;

/** Like `parse`, but memoised: expressions are re-evaluated on every keystroke. */
export function compile(src: string): Node {
  let hit = cache.get(src);
  if (hit === undefined) {
    try {
      hit = parse(src);
    } catch (e) {
      if (!(e instanceof ExpressionSyntaxError)) throw e;
      hit = e;
    }
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    cache.set(src, hit);
  }
  if (hit instanceof ExpressionSyntaxError) throw hit;
  return hit;
}
