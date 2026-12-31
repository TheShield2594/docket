/**
 * Signing in with an email address and a password, for people listed in a file.
 * For running this on a server of your own, for one workspace. Passwords are kept
 * only as scrypt hashes. People change their own account in the app, and admins
 * everyone's, there or with `scripts/people.ts`. The file is read again when it
 * changes, so taking someone out ends their sessions within seconds.
 */
import { createHmac, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { base32, newPassword, newRecovery, recoveryHash, seal, stepOf, unseal } from "./codes";
import { AccessDenied, AccountError, RANK, type Auth, type Member, type Role, type Session } from "./index";

export const WORKSPACE_ID = "wsp_main";
export const SESSION_DAYS = 14;
/** How long a change to the file can go unnoticed. */
const LOOK_EVERY = 2000;
const HOUR = 3_600_000;
/**
 * What a signed token is good for, and for how long. "people" is a session, "second" the second step
 * of signing in, and the rest are links in mail: to choose a first password or a new one, or to
 * prove that a new address is theirs.
 */
const LASTS = { people: SESSION_DAYS * 24 * HOUR, second: HOUR / 12, invite: 7 * 24 * HOUR, reset: HOUR, email: 24 * HOUR };
type Kind = keyof typeof LASTS;
const MOST_SESSIONS = 30;
export const PASSWORD_MIN = 10;
/** Longer ones are refused when set, so that nothing is quietly cut off. */
const PASSWORD_MAX = 1000;

interface SignIn {
  id: string;
  /** What the browser calls itself. */
  agent: string;
  at: number;
  /** To the hour or so. */
  used: number;
}
export interface Device {
  id: string;
  agent: string;
  at: Date;
  used: Date;
  /** The one that's asking. */
  here: boolean;
}
export const THEMES = ["dark", "light", "device"] as const;
export type Theme = (typeof THEMES)[number];
/** What someone new has in their menu. They add the rest when they want it. */
export const BASIC_APPS = ["today", "tasks", "calendar", "notes"];
export const CLOCKS = ["12", "24"] as const;
/** How times are written: 1:30 PM or 13:30. */
export type Clock = (typeof CLOCKS)[number];
export interface Prefs {
  theme?: Theme | undefined;
  /** 12 hours unless they've chosen otherwise. */
  clock?: Clock | undefined;
  /** Instead of the browser's. */
  tz?: string | undefined;
  /** The apps in their menu. All of them, unless they have chosen or are new. */
  apps?: string[] | undefined;
}
/** What's the same for everyone here. */
export interface Workspace {
  name?: string | undefined;
  /** Which picture it is. */
  logo?: string | undefined;
  /** Nobody gets in without two-step sign-in. */
  requireCodes?: boolean | undefined;
}
export interface LogEntry {
  at: string;
  by: string;
  /** Such as "added Bo Diaz as editor". */
  did: string;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** `scrypt$salt$hash`. */
  password: string;
  picture?: string | undefined;
  /** Where they're signed in. A session that isn't here is over. */
  sessions?: SignIn[] | undefined;
  /** They've been sent a link, and haven't chosen a password yet. The one they have is nobody's. */
  invited?: boolean | undefined;
  prefs?: Prefs | undefined;
  /** If they sign in with a code too: their app's secret, encrypted; the last code's half minute; and hashes of unused recovery codes. */
  codes?: { secret: string; last: number; recovery: string[] } | undefined;
}

const COST: ScryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const derive = (password: string, salt: Buffer) => new Promise<Buffer>((ok, no) => scrypt(password.normalize("NFKC"), salt, 32, COST, (e, key) => (e ? no(e) : ok(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return ["scrypt", salt.toString("base64url"), (await derive(password, salt)).toString("base64url")].join("$");
}
async function matches(password: string, hash: string): Promise<boolean> {
  const [kind, salt, key] = hash.split("$");
  if (kind !== "scrypt" || !salt || !key) return false;
  const [got, want] = [await derive(password, Buffer.from(salt, "base64url")), Buffer.from(key, "base64url")];
  return got.length === want.length && timingSafeEqual(got, want);
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+$/;
const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Everyone in the file. Nobody, if there's no file yet. */
export function readPeople(file: string): Person[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const people = JSON.parse(text) as Person[];
  const codesOk = (c: Person["codes"]) => c === undefined || (typeof c?.secret === "string" && typeof c.last === "number" && Array.isArray(c.recovery));
  const sessionsOk = (x: Person["sessions"]) => x === undefined || (Array.isArray(x) && x.every((y) => typeof y?.id === "string"));
  const ok = Array.isArray(people) && people.every((p) => [p.id, p.name, p.email, p.password].every((x) => typeof x === "string" && x) && /^usr_\w+$/.test(p.id) && Object.hasOwn(RANK, p.role) && codesOk(p.codes) && sessionsOk(p.sessions));
  if (!ok || new Set(people.map((p) => p.id)).size !== people.length || new Set(people.map((p) => p.email.toLowerCase())).size !== people.length) throw new Error(`${file} isn't a list of people as scripts/people.ts writes it.`);
  return people;
}
/** Replaces the file in one go, so nobody reads half of it. */
export function writePeople(file: string, people: Person[]): void {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.${randomBytes(4).toString("hex")}`;
  writeFileSync(next, `${JSON.stringify(people, null, 2)}\n`, { mode: 0o600 });
  renameSync(next, file);
}

/** One change at a time, across processes: the web app and `scripts/people.ts` both write the file. */
function locked<T>(file: string, run: () => T): T {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  for (let tries = 0; ; tries++) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      // It's held for milliseconds, so an old one was left by a process that was stopped.
      const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (since !== undefined && Date.now() - since > 10_000) rmSync(lock, { force: true });
      else if (tries >= 100) throw new AccountError("Someone else is changing who can sign in. Try again.");
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return run();
  } finally {
    rmSync(lock, { force: true });
  }
}
/** Beside the list of people: what's the same for everyone, and who changed what. */
const besides = (file: string, what: string) => `${file.replace(/\.json$/, "")}.${what}`;
export function readWorkspace(file: string): Workspace {
  try {
    return JSON.parse(readFileSync(besides(file, "workspace.json"), "utf8")) as Workspace;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}
/** The names of people who've left, by ID, so that what they did still says who it was. Nothing else of them is kept there. */
function readFormer(file: string): Record<string, string> {
  try {
    return JSON.parse(readFileSync(besides(file, "former.json"), "utf8")) as Record<string, string>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}
function replaceFile(file: string, text: string) {
  const next = `${file}.${randomBytes(4).toString("hex")}`;
  writeFileSync(next, text, { mode: 0o600 });
  renameSync(next, file);
}
const LOG_MOST = 2_000_000;
function log(file: string, entries: LogEntry[]) {
  if (!entries.length) return;
  const to = besides(file, "log.jsonl");
  appendFileSync(to, entries.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
  // The older half goes once there's a great deal.
  if (statSync(to).size > LOG_MOST) {
    const lines = readFileSync(to, "utf8").split("\n");
    replaceFile(to, lines.slice(lines.length >> 1).join("\n"));
  }
}
/** The latest first. */
export function readLog(file: string, most = 200): LogEntry[] {
  try {
    const lines = readFileSync(besides(file, "log.jsonl"), "utf8").split("\n").filter(Boolean);
    return lines.slice(-most).reverse().map((l) => JSON.parse(l) as LogEntry);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
type Note = (by: string, did: string) => void;
/** Reads the file, lets `change` alter the list, and writes it if what's left makes sense. What it notes is kept in the log. */
export function updatePeople<T>(file: string, change: (people: Person[], note: Note) => T): { result: T; people: Person[] } {
  return locked(file, () => {
    const people = readPeople(file);
    const admins = () => people.some((p) => p.role === "admin" && !p.invited);
    const had = admins();
    const before = people.map((p) => [p.id, p.name] as const);
    const notes: LogEntry[] = [];
    const result = change(people, (by, did) => void notes.push({ at: new Date().toISOString(), by, did }));
    // Someone has to be able to change the settings only admins can.
    if (had && !admins()) throw new AccountError("That's the only admin. Make someone else one first.");
    const gone = before.filter(([id]) => !people.some((p) => p.id === id));
    if (gone.length) replaceFile(besides(file, "former.json"), `${JSON.stringify({ ...readFormer(file), ...Object.fromEntries(gone) }, null, 2)}\n`);
    writePeople(file, people);
    log(file, notes);
    return { result, people };
  });
}
export function updateWorkspace(file: string, change: (w: Workspace, note: Note) => void): Workspace {
  return locked(file, () => {
    const w = readWorkspace(file);
    const notes: LogEntry[] = [];
    change(w, (by, did) => void notes.push({ at: new Date().toISOString(), by, did }));
    replaceFile(besides(file, "workspace.json"), `${JSON.stringify(w, null, 2)}\n`);
    log(file, notes);
    return w;
  });
}

const cleanName = (name: string): string => {
  const n = name.replace(/[\p{Cc}<>\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim();
  if (!n) throw new AccountError("Give a name.");
  if (n.length > 100) throw new AccountError("That name is too long.");
  return n;
};
const mustBeGood = (password: string) => {
  if (password.length < PASSWORD_MIN) throw new AccountError(`Use at least ${PASSWORD_MIN} characters.`);
  if (password.length > PASSWORD_MAX) throw new AccountError("That password is too long.");
};
const cleanRole = (role: string): Role => {
  if (!Object.hasOwn(RANK, role)) throw new AccountError("The role is admin, editor or viewer.");
  return role as Role;
};
/** An address nobody but `self` has. */
const cleanEmail = (people: Person[], email: string, self?: Person): string => {
  const e = email.trim();
  if (!EMAIL.test(e) || e.length > 254) throw new AccountError("That isn't an email address.");
  if (people.some((p) => p !== self && sameEmail(p.email, e))) throw new AccountError(`Someone here already has the address ${e}.`);
  return e;
};
const as = (role: Role) => (role === "viewer" ? "a viewer" : `an ${role}`);
/** Adds someone, with a password only this ever returns, or for an invitation, one that's nobody's. */
export async function addPerson(file: string, input: { name: string; email: string; role: string }, by: string, invited = false): Promise<{ person: Person; password: string; people: Person[] }> {
  const password = newPassword();
  const hash = await hashPassword(password);
  const { result, people } = updatePeople(file, (all, note) => {
    // The ID is never used again, even after they're removed: what they made still has it.
    const person: Person = { id: `usr_${randomBytes(10).toString("hex")}`, name: cleanName(input.name), email: cleanEmail(all, input.email), role: cleanRole(input.role), password: hash, prefs: { apps: [...BASIC_APPS] }, ...(invited ? { invited } : {}) };
    all.push(person);
    note(by, `${invited ? "invited" : "added"} ${person.name} <${person.email}> as ${as(person.role)}`);
    return person;
  });
  return { person: result, password, people };
}
/** Someone as admins see them. */
export interface Account extends Member {
  /** Whether they sign in with a code too. */
  codes: boolean;
  invited: boolean;
}
/** In, or on to the second step. */
export type SignedIn = { cookie: string } | { pending: string };

/**
 * Signing in, and changing accounts. Whatever changes how someone signs in ends their
 * other sessions. `agent` is what the browser calls itself, to tell people where they're signed in.
 * Throws `AccountError` for what can't be done, in words for the person.
 */
export interface PeopleAuth extends Auth {
  /** The cookie for whoever these belong to, or if they use codes, what `finishSignIn` needs. Null if they're wrong, which takes as long. */
  signIn(email: string, password: string, agent?: string): Promise<SignedIn | null>;
  /** Who is halfway through signing in, or null if that's been too long. */
  halfway(pending: string | undefined): string | null;
  /** The cookie, for a code from their app or an unused recovery code. */
  finishSignIn(pending: string | undefined, code: string, agent?: string): string | null;
  /** Someone who's signed in but has to turn on two-step sign-in before `sessionFromCookie` lets them be anyone. */
  heldUp(cookie: string | undefined): Session | null;
  /** Whether there's anyone who could sign in. */
  hasPeople(): boolean;

  /** For a link to choose a new password, or null if nobody has the address. */
  forgot(email: string): { token: string; name: string; email: string } | null;
  /** Who a link to choose a password is for, or null once it's been used or is too old. */
  invitee(token: string | undefined): { name: string; email: string; first: boolean } | null;
  choosePassword(token: string | undefined, password: string, agent?: string): Promise<SignedIn>;
  /** Whose new address a link proves, and what it is. */
  newEmail(token: string | undefined): { from: string; to: string } | null;
  confirmEmail(token: string | undefined): void;
  workspace(): Workspace;

  /** How the person signs in. */
  security(session: Session): { codes: boolean; recoveryLeft: number };
  rename(session: Session, name: string): void;
  /** Returns the one they had. */
  setPicture(session: Session, picture: string | null): string | null;
  changePassword(session: Session, current: string, next: string): Promise<string>;
  devices(session: Session): Device[];
  signOutOthers(session: Session): void;
  signOutDevice(session: Session, id: string): void;
  /** Remembers that this session is in use, now and then. */
  touch(session: Session): void;
  /** With `prove`, changes nothing, and returns what the link to the new address needs. */
  changeEmail(session: Session, email: string, password: string, prove: boolean): Promise<string | null>;
  prefs(session: Session): Prefs;
  setPrefs(session: Session, prefs: Prefs): void;
  /** A new secret for their authenticator app. Nothing changes until `turnOnCodes` has it back, with a code. */
  offerCodes(session: Session): { setup: string; secret: string; uri: string };
  turnOnCodes(session: Session, setup: string, code: string, password: string): Promise<string[]>;
  newRecoveryCodes(session: Session, password: string): Promise<string[]>;
  turnOffCodes(session: Session, password: string): Promise<void>;

  /** Everyone. For admins, like the rest of these. */
  accounts(session: Session): Account[];
  add(session: Session, input: { name: string; email: string; role: string }): Promise<{ user: Member["user"]; password: string }>;
  /** Adds someone who chooses their own password, through a link with this. */
  invite(session: Session, input: { name: string; email: string; role: string }): Promise<{ user: Member["user"]; token: string }>;
  inviteAgain(session: Session, id: string): { user: Member["user"]; token: string };
  /** Undefined leaves something as it is. Returns the logo there was, if it's been replaced. */
  setWorkspace(session: Session, input: { name?: string; logo?: string | null; requireCodes?: boolean }): string | null;
  history(session: Session): LogEntry[];
  edit(session: Session, id: string, input: { name?: string; email?: string; role?: string }): void;
  /** For someone else, who's then signed out everywhere. */
  resetPassword(session: Session, id: string): Promise<string>;
  /** For someone else who lost their app and recovery codes. */
  removeCodes(session: Session, id: string): void;
  /** Ends someone else's access. Returns their picture, to delete. */
  remove(session: Session, id: string): string | null;
}

export function createPeopleAuth({ secret, file, now = Date.now }: { /** At least 32 characters; signs the cookie. */ secret: string; file: string; now?: () => number }): PeopleAuth {
  if (secret.length < 32) throw new Error("The session secret must be at least 32 characters.");
  let people = readPeople(file);
  let looked = now();
  let shared = readWorkspace(file);
  let seen = stamp();

  function stamp(): string {
    return [file, besides(file, "workspace.json")]
      .map((f) => {
        const s = statSync(f, { throwIfNoEntry: false });
        return s ? `${s.ino} ${s.mtimeMs} ${s.size}` : "";
      })
      .join("|");
  }
  function all(): Person[] {
    if (now() - looked < LOOK_EVERY) return people;
    looked = now();
    const is = stamp();
    if (is === seen) return people;
    try {
      [people, shared] = [readPeople(file), readWorkspace(file)];
      seen = is;
    } catch (e) {
      // Keeps to who there was, rather than locking everyone out over a slip. Tried again next time.
      console.error(`People: ${(e as Error).message}`);
    }
    return people;
  }

  /** Known at once, and still read again soon, in case another process has changed it since. */
  function took(list: Person[]) {
    people = list;
    seen = "";
    looked = now();
  }
  /** Changes the file, and what's known here. */
  function update<T>(change: (people: Person[], note: Note) => T): T {
    const done = updatePeople(file, change);
    took(done.people);
    return done.result;
  }

  /**
   * Covers the password's hash, so a new one ends every session and link made with the old.
   * Links also cover the address they were sent to. `what` is which session it is, or the new address.
   */
  const sign = (p: Person, kind: Kind, what: string, until: string) => createHmac("sha256", secret).update([kind, p.id, what, until, p.password, ...(kind === "people" ? [] : [p.email])].join("\n")).digest("base64url");
  const token = (p: Person, kind: Kind, what = "-") => {
    const until = String(now() + LASTS[kind]);
    return `${p.id}.${what}.${until}.${sign(p, kind, what, until)}`;
  };
  function holder(value: string | undefined, kind: Kind, list = all()): { p: Person; what: string } | null {
    const [id, what, until, given, ...more] = value?.split(".") ?? [];
    const p = id ? list.find((x) => x.id === id) : undefined;
    if (!p || !what || !until || !given || more.length || !(Number(until) > now())) return null;
    const [a, b] = [Buffer.from(given), Buffer.from(sign(p, kind, what, until))];
    return a.length === b.length && timingSafeEqual(a, b) ? { p, what } : null;
  }
  /** Signs someone in on one more browser. */
  function enter(p: Person, agent = ""): string {
    const s: SignIn = { id: randomBytes(12).toString("base64url"), agent: agent.slice(0, 300), at: now(), used: now() };
    p.sessions = [...(p.sessions ?? []).filter((x) => x.at > now() - LASTS.people), s].slice(-MOST_SESSIONS);
    return token(p, "people", s.id);
  }
  /** Ends their sessions, all but this one. */
  const only = (p: Person, session?: Session) => void (p.sessions = (p.sessions ?? []).filter((x) => x.id === session?.id));
  const member = (p: Person): Member => ({ user: { id: p.id, name: p.name, email: p.email, ...(p.picture ? { picture: p.picture } : {}) }, workspaceId: WORKSPACE_ID, role: p.role });
  /** Whoever the cookie is for, whether or not they still have something to do. */
  function whose(value: string | undefined): { session: Session; p: Person } | null {
    const h = holder(value, "people");
    return h?.p.sessions?.some((x) => x.id === h.what) ? { p: h.p, session: { id: h.what, user: member(h.p).user, workspaceId: WORKSPACE_ID } } : null;
  }
  const mustSetUp = (p: Person) => !!shared.requireCodes && !p.codes;
  /** A link for choosing a password: which kind doesn't matter after this. */
  const forPassword = (value: string | undefined, list?: Person[]) => holder(value, "invite", list) ?? holder(value, "reset", list);

  const find = (list: Person[], id: string): Person => {
    const p = list.find((x) => x.id === id);
    if (!p) throw new AccountError("That person can't sign in here any more.");
    return p;
  };
  /** Changes the person's own account. */
  const own = <T>(session: Session, change: (p: Person, note: (did: string) => void, list: Person[]) => T): T => update((list, note) => {
    const p = find(list, session.user.id);
    return change(p, (did) => note(p.name, did), list);
  });
  /** The same, once they've given their password. */
  async function confirmed<T>(session: Session, password: string, change: (p: Person, note: (did: string) => void, list: Person[]) => T): Promise<T> {
    const hash = find(all(), session.user.id).password;
    if (!(await matches(password, hash))) throw new AccountError("That isn't your current password.");
    return own(session, (p, note, list) => {
      if (p.password !== hash) throw new AccountError("Your password has just been changed. Sign in again.");
      return change(p, note, list);
    });
  }
  const nameIn = (list: Person[], session: Session) => find(list, session.user.id).name;
  const mustBeAdmin = (session: Session, list = all()) => {
    if (list.find((p) => p.id === session.user.id)?.role !== "admin") throw new AccessDenied("Only admins can do that.");
  };
  /** Changes how someone signs in or whether they can. Not the admin's own: that takes their password. */
  const another = <T>(session: Session, id: string, change: (p: Person, note: (did: string) => void, list: Person[]) => T): T =>
    update((list, note) => {
      mustBeAdmin(session, list);
      if (id === session.user.id) throw new AccountError("That's you. Change your own account in your settings.");
      return change(find(list, id), (did) => note(nameIn(list, session), did), list);
    });

  let nobody: Promise<string> | undefined;

  return {
    hasPeople: () => all().length > 0,

    async signIn(email, password, agent) {
      const p = all().find((x) => sameEmail(x.email, email));
      const hash = p?.password;
      const right = await matches(password.slice(0, PASSWORD_MAX), hash ?? (await (nobody ??= hashPassword(randomBytes(16).toString("hex")))));
      if (!p || !right) return null;
      return update((list) => {
        const now = list.find((x) => x.id === p.id);
        if (now?.password !== hash) return null;
        return now!.codes ? { pending: token(now!, "second") } : { cookie: enter(now!, agent) };
      });
    },
    halfway: (pending) => holder(pending, "second")?.p.email ?? null,
    finishSignIn(pending, code, agent) {
      if (!holder(pending, "second")) return null;
      // Used up in the same step as it's checked, so that no code works twice.
      return update((list) => {
        const p = holder(pending, "second", list)?.p;
        if (!p?.codes) return null;
        const digits = code.replace(/\s/g, "");
        if (/^\d{6}$/.test(digits)) {
          const app = unseal(secret, p.id, p.codes.secret);
          const step = app && stepOf(app, digits, now(), p.codes.last);
          if (!step) return null;
          p.codes.last = step;
        } else {
          const at = p.codes.recovery.indexOf(recoveryHash(p.id, code.slice(0, 100)));
          if (at < 0) return null;
          p.codes.recovery.splice(at, 1);
        }
        return enter(p, agent);
      });
    },

    sessionFromCookie(value) {
      const w = whose(value);
      return w && !mustSetUp(w.p) ? w.session : null;
    },
    heldUp(value) {
      const w = whose(value);
      return w && mustSetUp(w.p) ? w.session : null;
    },

    forgot(email) {
      const p = all().find((x) => sameEmail(x.email, email));
      return p ? { token: token(p, "reset"), name: p.name, email: p.email } : null;
    },
    invitee(value) {
      const p = forPassword(value)?.p;
      return p ? { name: p.name, email: p.email, first: !!p.invited } : null;
    },
    async choosePassword(value, password, agent) {
      const old = () => new AccountError("That link has been used, or is too old. Ask for a new one.");
      if (!forPassword(value)) throw old();
      mustBeGood(password);
      const hash = await hashPassword(password);
      return update((list, note) => {
        const p = forPassword(value, list)?.p;
        if (!p) throw old();
        note(p.name, p.invited ? "accepted the invitation" : "chose a new password through a link");
        p.password = hash;
        p.invited = undefined;
        only(p);
        return p.codes ? { pending: token(p, "second") } : { cookie: enter(p, agent) };
      });
    },
    newEmail(value) {
      const h = holder(value, "email");
      return h ? { from: h.p.email, to: Buffer.from(h.what, "base64url").toString() } : null;
    },
    confirmEmail(value) {
      update((list, note) => {
        const h = holder(value, "email", list);
        if (!h) throw new AccountError("That link has been used, or is too old. Change your address in your settings again.");
        const to = cleanEmail(list, Buffer.from(h.what, "base64url").toString(), h.p);
        note(h.p.name, `changed their address from ${h.p.email} to ${to}`);
        h.p.email = to;
      });
    },
    workspace() {
      all();
      return shared;
    },

    requireWorkspaceRole(session, workspaceId, role) {
      if (!session) throw new AccessDenied("Sign in to continue.");
      const p = workspaceId === WORKSPACE_ID ? all().find((x) => x.id === session.user.id) : undefined;
      if (!p || RANK[p.role] < RANK[role]) throw new AccessDenied("You don't have access to this workspace.");
      return member(p);
    },

    listWorkspaceMembers: (workspaceId) => (workspaceId === WORKSPACE_ID ? all().map(member) : []),
    nameOf(workspaceId, userId) {
      if (workspaceId !== WORKSPACE_ID) return null;
      const former = readFormer(file);
      return all().find((p) => p.id === userId)?.name ?? (Object.hasOwn(former, userId) ? former[userId]! : null);
    },

    security(session) {
      const { codes } = find(all(), session.user.id);
      return { codes: !!codes, recoveryLeft: codes?.recovery.length ?? 0 };
    },
    rename: (session, name) => own(session, (p) => void (p.name = cleanName(name))),
    setPicture: (session, picture) =>
      own(session, (p) => {
        const had = p.picture ?? null;
        p.picture = picture ?? undefined;
        return had;
      }),
    async changePassword(session, current, next) {
      mustBeGood(next);
      if (next === current) throw new AccountError("That's the password you have now.");
      const hash = await hashPassword(next);
      return confirmed(session, current, (p, note) => {
        p.password = hash;
        only(p, session);
        note("changed their password");
        // Signed with the new password. If this session was ended meanwhile, it stays so.
        return token(p, "people", session.id);
      });
    },
    devices: (session) =>
      (find(all(), session.user.id).sessions ?? [])
        .filter((x) => x.at > now() - LASTS.people)
        .map((x) => ({ id: x.id, agent: x.agent, at: new Date(x.at), used: new Date(x.used), here: x.id === session.id }))
        .sort((a, b) => Number(b.here) - Number(a.here) || b.used.getTime() - a.used.getTime()),
    signOutOthers: (session) => own(session, (p) => only(p, session)),
    signOutDevice: (session, id) => own(session, (p) => void (p.sessions = p.sessions?.filter((x) => x.id !== id))),
    touch(session) {
      const due = (p?: Person) => p?.sessions?.find((x) => x.id === session.id && x.used < now() - HOUR);
      if (due(all().find((p) => p.id === session.user.id))) own(session, (p) => {
          const x = due(p);
          if (x) x.used = now();
        });
    },
    changeEmail: (session, email, password, prove) =>
      confirmed(session, password, (p, note, list) => {
        const to = cleanEmail(list, email, p);
        if (to === p.email) throw new AccountError("That's the address you have now.");
        if (prove) return token(p, "email", Buffer.from(to).toString("base64url"));
        note(`changed their address from ${p.email} to ${to}`);
        p.email = to;
        return null;
      }),
    prefs: (session) => all().find((p) => p.id === session.user.id)?.prefs ?? {},
    clockOf: (userId) => all().find((p) => p.id === userId)?.prefs?.clock ?? "12",
    setPrefs: (session, prefs) => own(session, (p) => void (p.prefs = { ...p.prefs, ...prefs })),
    offerCodes(session) {
      const { id, email } = find(all(), session.user.id);
      const app = randomBytes(20);
      const text = base32(app);
      return { setup: seal(secret, id, app), secret: text, uri: `otpauth://totp/Docket:${encodeURIComponent(email)}?secret=${text}&issuer=Docket` };
    },
    turnOnCodes: (session, setup, code, password) =>
      confirmed(session, password, (p, note) => {
        if (p.codes) throw new AccountError("Two-step sign-in is on already.");
        const app = unseal(secret, p.id, setup);
        if (!app) throw new AccountError("Start setting it up again.");
        const last = stepOf(app, code.replace(/\s/g, ""), now(), 0);
        if (!last) throw new AccountError("That code isn't right. Check that your phone's clock is, and try the next code.");
        const { codes, kept } = newRecovery(p.id);
        p.codes = { secret: setup, last, recovery: kept };
        only(p, session);
        note("turned on two-step sign-in");
        return codes;
      }),
    newRecoveryCodes: (session, password) =>
      confirmed(session, password, (p) => {
        if (!p.codes) throw new AccountError("Two-step sign-in is off.");
        const { codes, kept } = newRecovery(p.id);
        p.codes.recovery = kept;
        return codes;
      }),
    turnOffCodes: (session, password) =>
      confirmed(session, password, (p, note) => {
        if (shared.requireCodes) throw new AccountError("Everyone here has to use two-step sign-in.");
        p.codes = undefined;
        only(p, session);
        note("turned off two-step sign-in");
      }),

    accounts(session) {
      mustBeAdmin(session);
      return all().map((p) => ({ ...member(p), codes: !!p.codes, invited: !!p.invited }));
    },
    async add(session, input) {
      mustBeAdmin(session);
      const added = await addPerson(file, input, session.user.name);
      took(added.people);
      return { user: member(added.person).user, password: added.password };
    },
    async invite(session, input) {
      mustBeAdmin(session);
      const { person, people: now } = await addPerson(file, input, session.user.name, true);
      took(now);
      return { user: member(person).user, token: token(person, "invite") };
    },
    inviteAgain(session, id) {
      mustBeAdmin(session);
      const p = find(all(), id);
      if (!p.invited) throw new AccountError(`${p.name} has chosen a password already.`);
      return { user: member(p).user, token: token(p, "invite") };
    },
    setWorkspace(session, input) {
      mustBeAdmin(session);
      if (input.requireCodes && !find(all(), session.user.id).codes) throw new AccountError("Turn on two-step sign-in for yourself first, under Your account.");
      let had: string | null = null;
      shared = updateWorkspace(file, (w, note) => {
        const by = session.user.name;
        if (input.name !== undefined) {
          const name = input.name.trim() ? cleanName(input.name) : undefined;
          if (name !== w.name) note(by, name ? `named the workspace ${name}` : "took the workspace's name away");
          w.name = name;
        }
        if (input.logo !== undefined) {
          had = w.logo ?? null;
          w.logo = input.logo ?? undefined;
          note(by, input.logo ? "changed the workspace's logo" : "removed the workspace's logo");
        }
        if (input.requireCodes !== undefined && input.requireCodes !== !!w.requireCodes) {
          w.requireCodes = input.requireCodes;
          note(by, input.requireCodes ? "made two-step sign-in required" : "stopped requiring two-step sign-in");
        }
      });
      seen = "";
      return had;
    },
    history(session) {
      mustBeAdmin(session);
      return readLog(file);
    },
    edit: (session, id, input) =>
      update((list, note) => {
        mustBeAdmin(session, list);
        const p = find(list, id);
        const by = nameIn(list, session);
        const { name, email, role } = p;
        if (input.name !== undefined) p.name = cleanName(input.name);
        if (input.email !== undefined) p.email = cleanEmail(list, input.email, p);
        if (input.role !== undefined) p.role = cleanRole(input.role);
        if (p.name !== name) note(by, `renamed ${name} to ${p.name}`);
        if (p.email !== email) note(by, `changed ${p.name}'s address from ${email} to ${p.email}`);
        if (p.role !== role) note(by, `made ${p.name} ${as(p.role)}`);
      }),
    async resetPassword(session, id) {
      mustBeAdmin(session);
      const password = newPassword();
      const hash = await hashPassword(password);
      another(session, id, (p, note) => {
        p.password = hash;
        p.invited = undefined;
        only(p);
        note(`made a new password for ${p.name}`);
      });
      return password;
    },
    removeCodes: (session, id) =>
      another(session, id, (p, note) => {
        p.codes = undefined;
        only(p);
        note(`turned off two-step sign-in for ${p.name}`);
      }),
    remove: (session, id) =>
      another(session, id, (p, note, list) => {
        list.splice(list.indexOf(p), 1);
        note(`removed ${p.name} <${p.email}>`);
        return p.picture ?? null;
      }),
  };
}
