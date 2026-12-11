/**
 * Conservative check that a regular expression can't backtrack catastrophically.
 * Patterns run on the server against respondent input, so a pattern like
 * `(a+)+$` would be a denial-of-service risk. This rejects:
 *  - backreferences and lookaround,
 *  - a quantified group whose body contains an unbounded quantifier (`(a+){2}`, `(a*)*`),
 *  - an unboundedly quantified group whose body contains any quantifier or alternation (`(a|ab)+`).
 * Character classes (`[ab]+`) cover most real uses of the rejected shapes.
 */

export const MAX_PATTERN_LENGTH = 200;

export type PatternCheck = { ok: true } | { ok: false; reason: string };

interface GroupState {
  hasQuantifier: boolean;
  hasUnboundedQuantifier: boolean;
  hasAlternation: boolean;
}

export function checkPattern(pattern: string): PatternCheck {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return { ok: false, reason: `Pattern is longer than ${MAX_PATTERN_LENGTH} characters.` };
  }
  try {
    new RegExp(pattern, "u");
  } catch {
    return { ok: false, reason: "Pattern is not a valid regular expression." };
  }
  if (/\\[1-9]|\\k</.test(pattern)) {
    return { ok: false, reason: "Backreferences aren't allowed in patterns." };
  }
  if (/\(\?<?[=!]/.test(pattern)) {
    return { ok: false, reason: "Lookahead and lookbehind aren't allowed in patterns." };
  }

  const stack: GroupState[] = [{ hasQuantifier: false, hasUnboundedQuantifier: false, hasAlternation: false }];
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    const top = stack[stack.length - 1]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      i = skipClass(pattern, i);
      continue;
    }
    if (ch === "(") {
      stack.push({ hasQuantifier: false, hasUnboundedQuantifier: false, hasAlternation: false });
      i += pattern[i + 1] === "?" ? 3 : 1; // skip "(?:" style prefixes
      continue;
    }
    if (ch === "|") {
      top.hasAlternation = true;
      i++;
      continue;
    }
    if (ch === ")") {
      const group = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      const q = readQuantifier(pattern, i + 1);
      if (q && q.max > 1) {
        if (group.hasUnboundedQuantifier) {
          return { ok: false, reason: "Nested repetition such as (a+)+ isn't allowed: it can make matching extremely slow." };
        }
        if (q.unbounded && (group.hasQuantifier || group.hasAlternation)) {
          return { ok: false, reason: "A repeated group can't contain repetition or alternatives (e.g. (a|ab)+). Use a character class like [ab]+ instead." };
        }
        parent.hasQuantifier = true;
        parent.hasUnboundedQuantifier ||= q.unbounded;
        i = q.end;
      } else if (q) {
        // "?" or "{0,1}": the group runs at most once, so its contents can't compound.
        parent.hasQuantifier = true;
        i = q.end;
      } else {
        i++;
      }
      parent.hasQuantifier ||= group.hasQuantifier;
      parent.hasUnboundedQuantifier ||= group.hasUnboundedQuantifier;
      continue;
    }
    const q = readQuantifier(pattern, i);
    if (q) {
      top.hasQuantifier = true;
      top.hasUnboundedQuantifier ||= q.unbounded;
      i = q.end;
      continue;
    }
    i++;
  }
  return { ok: true };
}

function skipClass(p: string, start: number): number {
  let i = start + 1;
  while (i < p.length && p[i] !== "]") i += p[i] === "\\" ? 2 : 1;
  return i + 1;
}

function readQuantifier(p: string, i: number): { unbounded: boolean; max: number; end: number } | null {
  const ch = p[i];
  let end: number;
  let max: number;
  if (ch === "*" || ch === "+") {
    max = Infinity;
    end = i + 1;
  } else if (ch === "?") {
    max = 1;
    end = i + 1;
  } else if (ch === "{") {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(p.slice(i));
    if (!m) return null;
    max = m[2] === undefined ? Number(m[1]) : m[3] === "" ? Infinity : Number(m[3]);
    end = i + m[0].length;
  } else {
    return null;
  }
  if (p[end] === "?") end++; // lazy modifier
  return { unbounded: max === Infinity, max, end };
}
