/**
 * Everything a browser can call has to find out who's asking. This lists every page, route and
 * server action from the code, and checks each gets the session, itself or through what it calls.
 * What's open to anyone is named here, with why: adding to that should take a decision.
 *
 * Getting the session isn't the whole of it: the services then check the person's role in the
 * workspace, which their own tests cover.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
/** Sends someone who isn't signed in to do so. Routes under `api` answer 401 or 403 instead, after asking for the session: e2e/signed-out.spec.ts tries each. */
const guardsOf = (file: string) => new Set(file.startsWith("app/api/") ? ["requireSession", "currentSession"] : ["requireSession"]);

const OPEN: Record<string, string> = {
  // Signing in and out.
  "(platform)/sign-in/page": "to sign in",
  "(platform)/sign-in/page pick": "only with the development stand-in, which refuses to run in production",
  "(platform)/sign-in/page signIn": "checks the password, with a limit on tries",
  "(platform)/sign-in/page giveCode": "checks the code, with a limit on tries",
  "(platform)/sign-in/page startAgain": "only forgets their own first step",
  "(platform)/sign-in/actions forgot": "always says the same, with a limit",
  "(platform)/sign-in/actions choosePassword": "takes a signed link",
  "(platform)/sign-in/actions confirmEmail": "takes a signed link",
  "(platform)/sign-in/address/page": "takes a signed link",
  "(platform)/sign-in/choose/page": "takes a signed link",
  "(platform)/sign-in/forgot/page": "says nothing about anyone",
  "(platform)/settings/actions signOut": "only ends the caller's own session",
  // The same for everyone.
  "(welcome)/page": "the front page",
  "(legal)/privacy/page": "the same for everyone",
  "(legal)/terms/page": "the same for everyone",
  "(platform)/docket/forms/[formId]/responses/page": "only sends on to the inbox, which checks",
  "api/health/route GET": "says only that it's running",
  "api/notifications/devices/route GET": "says only whether this browser's own cookie is set",
  // Links in mail to stop it, which are signed.
  "api/docket/mail-off/route GET": "takes a signed link",
  "api/docket/mail-off/route POST": "takes a signed link",
  "api/notifications/off/route GET": "takes a signed link",
  "api/notifications/off/route POST": "takes a signed link",
  // Filling in a published form, with limits against spam. Private links are random, and kept as hashes.
  "(respondent)/f/[slug]/page": "a published form",
  "(respondent)/embed/[slug]/page": "a published form that allows it",
  "(respondent)/f/[slug]/actions submitResponse": "sends a published form",
  "(respondent)/f/[slug]/actions saveProgress": "saves a published form",
  "(respondent)/f/[slug]/actions emailResumeLink": "takes a private link",
  "(respondent)/f/[slug]/actions saveEdit": "takes a private link",
  "(respondent)/f/[slug]/actions submitPart": "takes a private link",
  "(respondent)/f/[slug]/actions savePart": "takes a private link",
  "(respondent)/f/[slug]/actions emailNextPart": "takes a private link",
  "(respondent)/f/[slug]/edit/[token]/page": "takes a private link",
  "(respondent)/f/[slug]/part/[token]/page": "takes a private link",
  "(respondent)/f/[slug]/resume/[token]/page": "takes a private link",
  "(respondent)/f/[slug]/logo/[fileId]/route GET": "a published form's own logo",
  "api/f/[slug]/challenge/route GET": "a puzzle against spam",
  "api/f/[slug]/events/route POST": "counts visits, without who",
  "api/f/[slug]/files/route POST": "adds a file to a published form",
  // People outside: booking a time, and guests in one channel.
  "(respondent)/book/[slug]/page": "a public booking page",
  "(respondent)/book/[slug]/actions openTimes": "a public booking page",
  "(respondent)/book/[slug]/actions book": "a public booking page",
  "(respondent)/book/change/[token]/page": "takes a private link",
  "(respondent)/book/change/[token]/actions changeTimes": "takes a private link",
  "(respondent)/book/change/[token]/actions moveBooking": "takes a private link",
  "(respondent)/book/change/[token]/actions cancelBooking": "takes a private link",
  "(respondent)/guest/join/[token]/page": "takes a private link",
  "(respondent)/guest/actions join": "takes a private link",
  "(respondent)/guest/[guestId]/page": "takes a guest's own cookie",
  "(respondent)/guest/[guestId]/live/route GET": "takes a guest's own cookie",
  "(respondent)/guest/actions say": "takes a guest's own cookie",
  "(respondent)/guest/actions unsay": "takes a guest's own cookie",
};

const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((f) => /^(app|lib|components)\/.*\.tsx?$/.test(f))
  .sort();

interface Source {
  tree: ts.SourceFile;
  /** Top-level things by name. */
  has: Map<string, ts.Node>;
  /** Name here → file it's from, and its name there. */
  from: Map<string, { file: string; name: string }>;
}
const cache = new Map<string, Source>();
function read(file: string): Source {
  const known = cache.get(file);
  if (known) return known;
  const tree = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const source: Source = { tree, has: new Map(), from: new Map() };
  for (const s of tree.statements) {
    if (ts.isFunctionDeclaration(s)) source.has.set(s.name?.text ?? "default", s);
    if (ts.isFunctionDeclaration(s) && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) source.has.set("default", s);
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations)
        if (ts.isIdentifier(d.name)) source.has.set(d.name.text, d);
        else for (const e of d.name.elements) if (ts.isBindingElement(e) && ts.isIdentifier(e.name)) source.has.set(e.name.text, d);
    if ((ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier)) {
      const target = find(file, s.moduleSpecifier.text);
      const names = ts.isImportDeclaration(s) ? s.importClause?.namedBindings : s.exportClause;
      if (target && names && (ts.isNamedImports(names) || ts.isNamedExports(names))) for (const n of names.elements) source.from.set(n.name.text, { file: target, name: (n.propertyName ?? n.name).text });
    }
  }
  cache.set(file, source);
  return source;
}
function find(from: string, what: string): string | null {
  const base = what.startsWith("@/") ? what.slice(2) : what.startsWith(".") ? join(dirname(from), what) : null;
  if (base === null) return null;
  return [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].map((f) => relative(root, join(root, f))).find((f) => existsSync(join(root, f))) ?? null;
}

/** Whether running this gets the session: it calls a guard, or a function of ours that does. */
function guarded(file: string, node: ts.Node, guards = guardsOf(file), seen = new Set<string>()): boolean {
  let found = false;
  const reach = (name: string) => {
    if (guards.has(name)) return true;
    const { has, from } = read(file);
    const [there, called] = has.has(name) ? [file, name] : [from.get(name)?.file, from.get(name)?.name];
    const key = `${there}#${called}`;
    if (!there || !called || seen.has(key)) return false;
    seen.add(key);
    const next = read(there).has.get(called);
    return !!next && guarded(there, next, guards, seen);
  };
  const look = (n: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && reach(n.expression.text)) found = true;
    // A function given to another, such as orNotFound(load) or cache(load).
    else if (ts.isCallExpression(n) && n.arguments.some((a) => ts.isIdentifier(a) && read(file).has.has(a.text) && reach(a.text))) found = true;
    else ts.forEachChild(n, look);
  };
  look(node);
  return found;
}

const startsWith = (body: ts.Node | undefined, words: string) =>
  !!body && (ts.isBlock(body) || ts.isSourceFile(body)) && body.statements.some((s, i) => i === 0 && ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === words);
const exported = (n: ts.Node) => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

function entrances(): { name: string; file: string; node: ts.Node }[] {
  const all: { name: string; file: string; node: ts.Node }[] = [];
  for (const file of files) {
    const { tree, has, from } = read(file);
    const short = file.replace(/^app\//, "").replace(/\.tsx?$/, "");
    if (/(^|\/)route\.ts$/.test(file)) {
      for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
        const node = has.get(method);
        if (node) all.push({ name: `${short} ${method}`, file, node });
        else if (from.has(method)) throw new Error(`${file}: say ${method} there, so that it can be checked.`);
      }
    } else if (/(^|\/)page\.tsx$/.test(file)) {
      all.push({ name: short, file, node: has.get("default") ?? tree });
    }
    if (startsWith(tree, "use server"))
      for (const s of tree.statements) {
        if (ts.isExportDeclaration(s) && !s.isTypeOnly) throw new Error(`${file}: export each action where it's written, so that it can be checked.`);
        if (!exported(s)) continue;
        if (ts.isFunctionDeclaration(s)) all.push({ name: `${short} ${s.name?.text}`, file, node: s });
        if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) all.push({ name: `${short} ${d.name.getText()}`, file, node: d });
      }
    else {
      const look = (n: ts.Node) => {
        if (ts.isFunctionLike(n) && "body" in n && startsWith(n.body, "use server")) all.push({ name: `${short} ${(n.name ?? (ts.isVariableDeclaration(n.parent) ? n.parent.name : undefined))?.getText() ?? "action"}`, file, node: n });
        ts.forEachChild(n, look);
      };
      look(tree);
    }
  }
  return all;
}

const all = entrances();

it("finds the pages, routes and actions", () => {
  expect(all.length).toBeGreaterThan(300);
  for (const name of ["(platform)/docket/responses/page", "api/docket/files/[fileId]/route GET", "(platform)/docket/responses/actions setStatus", "(platform)/sign-in/page signIn"]) expect(all.map((e) => e.name)).toContain(name);
});

it("checks who's asking, everywhere that isn't meant to be open", () => {
  const unguarded = all.filter((e) => !guarded(e.file, e.node)).map((e) => e.name);
  expect(unguarded.filter((name) => !(name in OPEN))).toEqual([]);
  // Nothing stays on the list once it's gone, or has a guard.
  expect(Object.keys(OPEN).filter((name) => !unguarded.includes(name))).toEqual([]);
});
