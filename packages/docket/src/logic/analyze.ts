import type { Field, GroupField } from "../schema/fields";
import { isChoiceField } from "../schema/fields";
import type { FormDefinition } from "../schema/form";
import { checkPattern } from "../schema/safe-pattern";
import { fillerOf, indexForm, looksLikeDate, type FormIndex, type Issue, type IssuePath } from "../schema/structure";
import { arityText } from "./evaluator";
import { getFunction } from "./functions";
import { compile, ExpressionSyntaxError, type Node } from "./parser";
import { findUnclosedPlaceholder, parseTemplate } from "./template";

/** Where an expression is evaluated: top level, or inside the rows of a repeating group. */
export interface Scope {
  group: GroupField | null;
}

/**
 * What an expression location is for. Only `visibility` and `value` affect
 * what a field's value is, so only they take part in cycle detection.
 */
export type ExpressionRole = "visibility" | "value" | "other";

export interface ExpressionSite {
  source: string;
  path: IssuePath;
  scope: Scope;
  /** For templates, the offset of the expression inside the text. */
  offset: number;
  role: ExpressionRole;
  /** Field IDs whose value or visibility this expression feeds (for `visibility`/`value` roles). */
  owners: string[];
}

export interface ExpressionCheck {
  issues: Omit<Issue, "path">[];
  /** Field IDs this expression reads, as nodes of the dependency graph. */
  dependencies: Set<string>;
}

/** Checks one expression against the form: syntax, functions, arity, field references and scope. */
export function checkExpression(source: string, scope: Scope, index: FormIndex): ExpressionCheck {
  const issues: Omit<Issue, "path">[] = [];
  const dependencies = new Set<string>();
  let ast: Node;
  try {
    ast = compile(source);
  } catch (e) {
    if (!(e instanceof ExpressionSyntaxError)) throw e;
    issues.push({ code: "expression_syntax", message: e.message, span: { start: e.start, end: e.end } });
    return { issues, dependencies };
  }

  const problem = (node: Node, code: string, message: string, severity: "error" | "warning" = "error") =>
    issues.push({ code, message, severity, span: { start: node.start, end: node.end } });

  const visit = (node: Node): void => {
    switch (node.type) {
      case "literal":
        return;
      case "list":
        node.items.forEach(visit);
        return;
      case "unary":
        visit(node.arg);
        return;
      case "logical":
        visit(node.left);
        visit(node.right);
        return;
      case "binary":
        visit(node.left);
        visit(node.right);
        checkOptionComparison(node, index, problem);
        return;
      case "call": {
        node.args.forEach(visit);
        const fn = getFunction(node.name);
        if (!fn) {
          problem(node, "unknown_function", `Unknown function "${node.name}".`);
          return;
        }
        if (node.args.length < fn.minArgs || node.args.length > fn.maxArgs) {
          problem(node, "wrong_arity", `${node.name}() takes ${arityText(fn.minArgs, fn.maxArgs)}.`);
        }
        for (const i of fn.literalArgs ?? []) {
          const arg = node.args[i];
          if (!arg) continue;
          if (arg.type !== "literal" || typeof arg.value !== "string") {
            problem(arg, "not_literal", `${node.name}() needs this argument written in quotes.`);
          } else if (node.name === "matches") {
            const check = checkPattern(arg.value);
            if (!check.ok) problem(arg, "unsafe_pattern", check.reason);
          }
        }
        return;
      }
      case "ref":
        resolveRef(node, scope, index, problem, dependencies);
        return;
    }
  };
  visit(ast);
  return { issues, dependencies };
}

function resolveRef(
  node: Extract<Node, { type: "ref" }>,
  scope: Scope,
  index: FormIndex,
  problem: (node: Node, code: string, message: string) => void,
  dependencies: Set<string>,
): void {
  const [head, ...rest] = node.path as [string, ...string[]];
  const written = node.path.join(".");

  if (head === "$index") {
    if (!scope.group) problem(node, "scope", "$index can only be used inside a repeating group.");
    else if (rest.length) problem(node, "unknown_field", "$index is a number and has no fields.");
    return;
  }

  const entry = index.fields.get(head);
  if (!entry) {
    problem(node, "unknown_field", `There's no field with the ID "${head}".`);
    return;
  }
  const field = entry.field;
  if (field.type === "content") {
    problem(node, "no_value", `"${head}" is a text block and has no value.`);
    return;
  }

  if (entry.group) {
    // A field inside a repeating group: only its own rows can see it directly.
    if (scope.group?.id !== entry.group.id) {
      problem(
        node,
        "scope",
        `"${head}" is inside the repeating group "${entry.group.id}". Outside it, use ${entry.group.id}.${head} (a list), e.g. sum(${entry.group.id}.${head}).`,
      );
      return;
    }
    if (rest.length) {
      problem(node, "unknown_field", `"${head}" has no fields inside it, so "${written}" doesn't exist.`);
      return;
    }
    dependencies.add(head);
    return;
  }

  if (field.type === "group") {
    if (rest.length === 0) {
      dependencies.add(head);
      return;
    }
    const [childId, ...more] = rest as [string, ...string[]];
    const child = field.fields.find((c) => c.id === childId);
    if (!child) {
      problem(node, "unknown_field", `The repeating group "${head}" has no field "${childId}".`);
      return;
    }
    if (child.type === "content") {
      problem(node, "no_value", `"${childId}" is a text block and has no value.`);
      return;
    }
    if (more.length) {
      problem(node, "unknown_field", `"${head}.${childId}" has no fields inside it, so "${written}" doesn't exist.`);
      return;
    }
    dependencies.add(childId);
    return;
  }

  if (rest.length) {
    problem(node, "unknown_field", `"${head}" has no fields inside it, so "${written}" doesn't exist.`);
    return;
  }
  dependencies.add(head);
}

/**
 * Warns about `state == "Indiana"` when the stored option value is `"IN"`:
 * the most likely logic bug, since labels and values differ.
 */
function checkOptionComparison(
  node: Extract<Node, { type: "binary" }>,
  index: FormIndex,
  problem: (node: Node, code: string, message: string, severity?: "error" | "warning") => void,
): void {
  const choiceOf = (n: Node): Field | null => {
    if (n.type !== "ref") return null;
    const id = n.path[n.path.length - 1]!;
    const field = index.fields.get(id)?.field;
    return field && isChoiceField(field) ? field : null;
  };
  const literals = (n: Node): Node[] =>
    n.type === "literal" && typeof n.value === "string" ? [n] : n.type === "list" ? n.items.filter((i) => i.type === "literal" && typeof i.value === "string") : [];

  let field: Field | null = null;
  let candidates: Node[] = [];
  if (node.op === "==" || node.op === "!=") {
    field = choiceOf(node.left) ?? choiceOf(node.right);
    candidates = choiceOf(node.left) ? literals(node.right) : literals(node.left);
  } else if (node.op === "in" || node.op === "not in") {
    field = choiceOf(node.left);
    candidates = field ? literals(node.right) : [];
  }
  if (!field || !isChoiceField(field)) return;
  const values = new Set(field.options.map((o) => o.value));
  if ("allowOther" in field && field.allowOther) values.add("_other");
  for (const lit of candidates) {
    const v = (lit as Extract<Node, { type: "literal" }>).value as string;
    if (values.has(v)) continue;
    const byLabel = field.options.find((o) => o.label === v);
    problem(
      lit,
      "unknown_option",
      byLabel
        ? `"${v}" is an option label. Compare with its value instead: "${byLabel.value}".`
        : `"${field.id}" has no option with the value "${v}".`,
      "warning",
    );
  }
}

/** Every expression and template in the form, with the scope it runs in. */
export function expressionSites(def: FormDefinition): ExpressionSite[] {
  const sites: ExpressionSite[] = [];
  const top: Scope = { group: null };

  const expr = (source: string | undefined, path: IssuePath, scope: Scope, role: ExpressionRole, owners: string[]) => {
    if (source !== undefined) sites.push({ source, path, scope, offset: 0, role, owners });
  };
  const template = (text: string | undefined, path: IssuePath, scope: Scope) => {
    if (text === undefined) return;
    for (const part of parseTemplate(text)) {
      if (part.type === "expr" && part.source) sites.push({ source: part.source, path, scope, offset: part.offset, role: "other", owners: [] });
    }
  };

  const fieldSites = (field: Field, path: IssuePath, scope: Scope, containerOwners: (ids: string[]) => void) => {
    const own = [field.id];
    expr("visibleIf" in field ? field.visibleIf : undefined, [...path, "visibleIf"], scope, "visibility", own);
    template(field.label, [...path, "label"], scope);
    if ("description" in field) template(field.description, [...path, "description"], scope);
    if ("requiredIf" in field) expr(field.requiredIf, [...path, "requiredIf"], scope, "other", []);
    if ("validations" in field) {
      field.validations?.forEach((rule, i) => expr(rule.expr, [...path, "validations", i, "expr"], scope, "other", []));
    }
    switch (field.type) {
      case "calculated":
        expr(field.expr, [...path, "expr"], scope, "value", own);
        break;
      case "content":
        template(field.body, [...path, "body"], scope);
        break;
      case "date":
        if (field.min !== undefined && !looksLikeDate(field.min)) expr(field.min, [...path, "min"], scope, "other", []);
        if (field.max !== undefined && !looksLikeDate(field.max)) expr(field.max, [...path, "max"], scope, "other", []);
        break;
      case "group": {
        const inner: Scope = { group: field };
        template(field.rowLabel, [...path, "rowLabel"], inner);
        field.fields.forEach((child, ci) => fieldSites(child, [...path, "fields", ci], inner, () => {}));
        break;
      }
    }
    containerOwners(own);
  };

  def.pages.forEach((page, pi) => {
    const pagePath: IssuePath = ["pages", pi];
    template(page.title, [...pagePath, "title"], top);
    const pageOwners: string[] = [];
    if (page.visibleIf !== undefined) sites.push({ source: page.visibleIf, path: [...pagePath, "visibleIf"], scope: top, offset: 0, role: "visibility", owners: pageOwners });
    page.sections.forEach((section, si) => {
      const sectionPath: IssuePath = [...pagePath, "sections", si];
      template(section.title, [...sectionPath, "title"], top);
      template(section.description, [...sectionPath, "description"], top);
      const sectionOwners: string[] = [];
      if (section.visibleIf !== undefined) sites.push({ source: section.visibleIf, path: [...sectionPath, "visibleIf"], scope: top, offset: 0, role: "visibility", owners: sectionOwners });
      section.fields.forEach((field, fi) => {
        fieldSites(field, [...sectionPath, "fields", fi], top, (ids) => {
          sectionOwners.push(...ids);
          pageOwners.push(...ids);
        });
      });
    });
  });

  const confirmation = def.settings.confirmation;
  template(confirmation.title, ["settings", "confirmation", "title"], top);
  template(confirmation.message, ["settings", "confirmation", "message"], top);
  template(def.settings.receipt.email?.intro, RECEIPT_INTRO, top);
  return sites;
}

const RECEIPT_INTRO: IssuePath = ["settings", "receipt", "email", "intro"];
/**
 * Forms could be published with any `{{` in the receipt before it took answers. They must stay
 * open, so problems there are only warned about.
 */
const lenient = (issue: Issue): Issue => (issue.path.join() === RECEIPT_INTRO.join() ? { ...issue, severity: "warning" } : issue);

export interface FormAnalysis {
  issues: Issue[];
  /**
   * Field IDs in an order where each field comes after everything its
   * visibility and value depend on. The engine evaluates in this order.
   * Only meaningful when there are no `cycle` issues.
   */
  order: string[];
  /** For each field, the fields its visibility or value reads (including through its page, section and group). */
  dependencies: Map<string, Set<string>>;
}

/** Checks all logic in a form and works out the evaluation order. */
export function analyzeForm(def: FormDefinition, index: FormIndex = indexForm(def)): FormAnalysis {
  const issues: Issue[] = [];
  const dependencies = new Map<string, Set<string>>();
  for (const id of index.order) dependencies.set(id, new Set());

  // A field inside a group is only visible when its group is.
  for (const [id, entry] of index.fields) {
    if (entry.group) dependencies.get(id)!.add(entry.group.id);
  }

  for (const site of expressionSites(def)) {
    const check = checkExpression(site.source, site.scope, index);
    for (const issue of check.issues) {
      issues.push({
        ...issue,
        path: site.path,
        span: issue.span && { start: issue.span.start + site.offset, end: issue.span.end + site.offset },
      });
    }
    issues.push(...fromLater(def, index, site, check.dependencies));
    if (site.role !== "other") {
      for (const owner of site.owners) {
        const deps = dependencies.get(owner);
        if (deps) for (const d of check.dependencies) deps.add(d);
      }
    }
  }

  for (const site of templateTexts(def)) {
    const at = findUnclosedPlaceholder(site.text);
    if (at !== -1) {
      issues.push({ path: site.path, code: "unclosed_placeholder", message: 'This "{{" has no matching "}}".', span: { start: at, end: at + 2 } });
    }
    for (const part of parseTemplate(site.text)) {
      if (part.type === "expr" && part.source === "") {
        issues.push({ path: site.path, code: "empty_placeholder", message: "This {{ }} placeholder is empty.", span: { start: part.start, end: part.end } });
      }
    }
  }

  const { order, cycles } = topologicalOrder(index.order, dependencies);
  for (const cycle of cycles) {
    const first = index.fields.get(cycle[0]!)!;
    issues.push({
      path: first.path,
      code: "cycle",
      message: `Circular logic: ${[...cycle, cycle[0]].join(" → ")}. A field's visibility or calculation can't depend on itself.`,
    });
  }
  return { issues: issues.map(lenient), order, dependencies };
}

/**
 * With several people, what one is asked can't turn on what a later one says: their part
 * is sent, and stays as it is, before the later one has begun.
 */
function fromLater(def: FormDefinition, index: FormIndex, { path, offset, source }: ExpressionSite, reads: Set<string>): Issue[] {
  const people = def.settings.participants ?? [];
  if (!people.length || path[0] !== "pages") return [];
  const page = def.pages[path[1] as number]!;
  const sections = path[2] === "sections" ? [page.sections[path[3] as number]!] : page.sections;
  const first = Math.min(...sections.map((s) => fillerOf(def, s.id)).filter((i) => i >= 0));
  return [...reads].flatMap((id) => {
    const { field, section } = index.fields.get(id)!;
    const who = fillerOf(def, section.id);
    // Links fill hidden fields in at the very start.
    if (who <= first || field.type === "hidden") return [];
    return [{ path, code: "from_later_person", message: `${people[first]!.label} fills this in before ${people[who]!.label} has answered "${id}", so it can't use that answer.`, span: { start: offset, end: offset + source.length } }];
  });
}

function templateTexts(def: FormDefinition): { text: string; path: IssuePath }[] {
  const out: { text: string; path: IssuePath }[] = [];
  const add = (text: string | undefined, path: IssuePath) => {
    if (text !== undefined) out.push({ text, path });
  };
  const fieldTexts = (field: Field, path: IssuePath) => {
    add(field.label, [...path, "label"]);
    if ("description" in field) add(field.description, [...path, "description"]);
    if (field.type === "content") add(field.body, [...path, "body"]);
    if (field.type === "group") {
      add(field.rowLabel, [...path, "rowLabel"]);
      field.fields.forEach((child, ci) => fieldTexts(child, [...path, "fields", ci]));
    }
  };
  def.pages.forEach((page, pi) => {
    add(page.title, ["pages", pi, "title"]);
    page.sections.forEach((section, si) => {
      const sp: IssuePath = ["pages", pi, "sections", si];
      add(section.title, [...sp, "title"]);
      add(section.description, [...sp, "description"]);
      section.fields.forEach((field, fi) => fieldTexts(field, [...sp, "fields", fi]));
    });
  });
  add(def.settings.confirmation.title, ["settings", "confirmation", "title"]);
  add(def.settings.confirmation.message, ["settings", "confirmation", "message"]);
  add(def.settings.receipt.email?.intro, RECEIPT_INTRO);
  return out;
}

/**
 * Depth-first topological sort in document order, so independent fields keep
 * their natural order. Returns each distinct cycle once.
 */
export function topologicalOrder(ids: readonly string[], deps: ReadonlyMap<string, ReadonlySet<string>>): { order: string[]; cycles: string[][] } {
  const order: string[] = [];
  const cycles: string[][] = [];
  const seenCycles = new Set<string>();
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  const visit = (id: string): void => {
    const s = state.get(id);
    if (s === "done") return;
    if (s === "visiting") {
      const cycle = stack.slice(stack.indexOf(id));
      const key = [...cycle].sort().join(",");
      if (!seenCycles.has(key)) {
        seenCycles.add(key);
        cycles.push(cycle);
      }
      return;
    }
    state.set(id, "visiting");
    stack.push(id);
    for (const dep of deps.get(id) ?? []) visit(dep);
    stack.pop();
    state.set(id, "done");
    order.push(id);
  };
  for (const id of ids) visit(id);
  return { order, cycles };
}
