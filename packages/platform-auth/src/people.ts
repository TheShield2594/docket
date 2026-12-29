/**
 * Signing in with an email address and a password, for people listed in a file.
 * For running this on a server of your own, for one workspace. Passwords are kept
 * only as scrypt hashes. People change their own account in the app, and admins
 * everyone's, there or with `scripts/people.ts`. The file is read again when it
 * changes, so taking someone out ends their sessions within seconds.
 */
import { createHmac, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { base32, newPassword, newRecovery, recoveryHash, seal, stepOf, unseal } from "./codes";
import { AccessDenied, AccountError, RANK, type Auth, type Member, type Role, type Session } from "./index";

export const WORKSPACE_ID = "wsp_main";
export const SESSION_DAYS = 14;
/** How long a change to the file can go unnoticed. */
const LOOK_EVERY = 2000;
/** How long someone has for the second step of signing in. */
const SECOND_STEP = 5 * 60_000;
export const PASSWORD_MIN = 10;
/** Longer ones are refused when set, so that nothing is quietly cut off. */
const PASSWORD_MAX = 1000;

export interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** `scrypt$salt$hash`. */
  password: string;
  picture?: string | undefined;
  /** Changed to end their sessions without a new password. */
  epoch?: string | undefined;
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
  const ok = Array.isArray(people) && people.every((p) => [p.id, p.name, p.email, p.password].every((x) => typeof x === "string" && x) && /^usr_\w+$/.test(p.id) && Object.hasOwn(RANK, p.role) && codesOk(p.codes));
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
/** Reads the file, lets `change` alter the list, and writes it if what's left makes sense. */
export function updatePeople<T>(file: string, change: (people: Person[]) => T): { result: T; people: Person[] } {
  return locked(file, () => {
    const people = readPeople(file);
    const admins = () => people.some((p) => p.role === "admin");
    const had = admins();
    const result = change(people);
    // Someone has to be able to change the settings only admins can.
    if (had && !admins()) throw new AccountError("That's the only admin. Make someone else one first.");
    writePeople(file, people);
    return { result, people };
  });
}

const cleanName = (name: string): string => {
  const n = name.replace(/[\p{Cc}<>\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim();
  if (!n) throw new AccountError("Give a name.");
  if (n.length > 100) throw new AccountError("That name is too long.");
  return n;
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
/** Adds someone with a new password, which only this ever returns. */
export async function addPerson(file: string, input: { name: string; email: string; role: string }): Promise<{ person: Person; password: string; people: Person[] }> {
  const password = newPassword();
  const hash = await hashPassword(password);
  const { result, people } = updatePeople(file, (all) => {
    // The ID is never used again, even after they're removed: what they made still has it.
    const person: Person = { id: `usr_${randomBytes(10).toString("hex")}`, name: cleanName(input.name), email: cleanEmail(all, input.email), role: cleanRole(input.role), password: hash };
    all.push(person);
    return person;
  });
  return { person: result, password, people };
}

/** Someone as admins see them. */
export interface Account extends Member {
  /** Whether they sign in with a code too. */
  codes: boolean;
}

/**
 * Signing in, and changing accounts. Whatever changes how someone signs in ends their
 * sessions, so those return a new cookie for the browser it was done in.
 * Throws `AccountError` for what can't be done, in words for the person.
 */
export interface PeopleAuth extends Auth {
  /** The cookie for whoever these belong to, or if they use codes, what `finishSignIn` needs. Null if they're wrong, which takes as long. */
  signIn(email: string, password: string): Promise<{ cookie: string } | { pending: string } | null>;
  /** Who is halfway through signing in, or null if that's been too long. */
  halfway(pending: string | undefined): string | null;
  /** The cookie, for a code from their app or an unused recovery code. */
  finishSignIn(pending: string | undefined, code: string): string | null;
  /** Whether there's anyone who could sign in. */
  hasPeople(): boolean;

  /** How the person signs in. */
  security(session: Session): { codes: boolean; recoveryLeft: number };
  rename(session: Session, name: string): void;
  /** Returns the one they had. */
  setPicture(session: Session, picture: string | null): string | null;
  changePassword(session: Session, current: string, next: string): Promise<string>;
  signOutOthers(session: Session): string;
  /** A new secret for their authenticator app. Nothing changes until `turnOnCodes` has it back, with a code. */
  offerCodes(session: Session): { setup: string; secret: string; uri: string };
  turnOnCodes(session: Session, setup: string, code: string, password: string): Promise<{ cookie: string; recovery: string[] }>;
  newRecoveryCodes(session: Session, password: string): Promise<string[]>;
  turnOffCodes(session: Session, password: string): Promise<string>;

  /** Everyone. For admins, like the rest of these. */
  accounts(session: Session): Account[];
  add(session: Session, input: { name: string; email: string; role: string }): Promise<{ user: Member["user"]; password: string }>;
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
  let seen = stamp();

  function stamp(): string {
    try {
      const s = statSync(file);
      return `${s.ino} ${s.mtimeMs} ${s.size}`;
    } catch {
      return "";
    }
  }
  function all(): Person[] {
    if (now() - looked < LOOK_EVERY) return people;
    looked = now();
    const is = stamp();
    if (is === seen) return people;
    try {
      people = readPeople(file);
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
  function update<T>(change: (people: Person[]) => T): T {
    const done = updatePeople(file, change);
    took(done.people);
    return done.result;
  }

  /**
   * Covers the password's hash and the epoch, so a new one of either ends the sessions made with the old.
   * "people" is a session, and "second" is only good for the second step of signing in.
   */
  const sign = (p: Person, until: string, kind: "people" | "second") => createHmac("sha256", secret).update([kind, p.id, until, p.password, ...(p.epoch ? [p.epoch] : [])].join("\n")).digest("base64url");
  const token = (p: Person, kind: "people" | "second") => {
    const until = String(now() + (kind === "people" ? SESSION_DAYS * 86_400_000 : SECOND_STEP));
    return `${p.id}.${until}.${sign(p, until, kind)}`;
  };
  function holder(value: string | undefined, kind: "people" | "second"): Person | null {
    const [id, until, given, ...more] = value?.split(".") ?? [];
    const p = id ? all().find((x) => x.id === id) : undefined;
    if (!p || !until || !given || more.length || !(Number(until) > now())) return null;
    const [a, b] = [Buffer.from(given), Buffer.from(sign(p, until, kind))];
    return a.length === b.length && timingSafeEqual(a, b) ? p : null;
  }
  const member = (p: Person): Member => ({ user: { id: p.id, name: p.name, email: p.email, ...(p.picture ? { picture: p.picture } : {}) }, workspaceId: WORKSPACE_ID, role: p.role });
  const newEpoch = () => randomBytes(9).toString("base64url");

  const find = (list: Person[], id: string): Person => {
    const p = list.find((x) => x.id === id);
    if (!p) throw new AccountError("That person can't sign in here any more.");
    return p;
  };
  /** Changes the person's own account. */
  const own = <T>(session: Session, change: (p: Person) => T): T => update((list) => change(find(list, session.user.id)));
  /** The same, once they've given their password. */
  async function confirmed<T>(session: Session, password: string, change: (p: Person) => T): Promise<T> {
    const hash = find(all(), session.user.id).password;
    if (!(await matches(password, hash))) throw new AccountError("That isn't your current password.");
    return own(session, (p) => {
      if (p.password !== hash) throw new AccountError("Your password has just been changed. Sign in again.");
      return change(p);
    });
  }
  const mustBeAdmin = (session: Session, list = all()) => {
    if (list.find((p) => p.id === session.user.id)?.role !== "admin") throw new AccessDenied("Only admins can do that.");
  };
  /** Changes how someone signs in or whether they can. Not the admin's own: that takes their password. */
  const another = <T>(session: Session, id: string, change: (p: Person, list: Person[]) => T): T =>
    update((list) => {
      mustBeAdmin(session, list);
      if (id === session.user.id) throw new AccountError("That's you. Change your own account in your settings.");
      return change(find(list, id), list);
    });

  let nobody: Promise<string> | undefined;

  return {
    hasPeople: () => all().length > 0,

    async signIn(email, password) {
      const p = all().find((x) => sameEmail(x.email, email));
      const right = await matches(password.slice(0, PASSWORD_MAX), p?.password ?? (await (nobody ??= hashPassword(randomBytes(16).toString("hex")))));
      if (!p || !right) return null;
      return p.codes ? { pending: token(p, "second") } : { cookie: token(p, "people") };
    },
    halfway: (pending) => holder(pending, "second")?.email ?? null,
    finishSignIn(pending, code) {
      const id = holder(pending, "second")?.id;
      if (!id) return null;
      // Used up in the same step as it's checked, so that no code works twice.
      return update((list) => {
        const p = list.find((x) => x.id === id);
        if (!p?.codes || !holder(pending, "second")) return null;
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
        return token(p, "people");
      });
    },

    sessionFromCookie(value) {
      const p = holder(value, "people");
      return p ? { user: member(p).user, workspaceId: WORKSPACE_ID } : null;
    },

    requireWorkspaceRole(session, workspaceId, role) {
      if (!session) throw new AccessDenied("Sign in to continue.");
      const p = workspaceId === WORKSPACE_ID ? all().find((x) => x.id === session.user.id) : undefined;
      if (!p || RANK[p.role] < RANK[role]) throw new AccessDenied("You don't have access to this workspace.");
      return member(p);
    },

    listWorkspaceMembers: (workspaceId) => (workspaceId === WORKSPACE_ID ? all().map(member) : []),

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
      if (next.length < PASSWORD_MIN) throw new AccountError(`Use at least ${PASSWORD_MIN} characters.`);
      if (next.length > PASSWORD_MAX) throw new AccountError("That password is too long.");
      if (next === current) throw new AccountError("That's the password you have now.");
      const hash = await hashPassword(next);
      return confirmed(session, current, (p) => {
        p.password = hash;
        return token(p, "people");
      });
    },
    signOutOthers: (session) =>
      own(session, (p) => {
        p.epoch = newEpoch();
        return token(p, "people");
      }),
    offerCodes(session) {
      const { id, email } = find(all(), session.user.id);
      const app = randomBytes(20);
      const text = base32(app);
      return { setup: seal(secret, id, app), secret: text, uri: `otpauth://totp/Docket:${encodeURIComponent(email)}?secret=${text}&issuer=Docket` };
    },
    turnOnCodes: (session, setup, code, password) =>
      confirmed(session, password, (p) => {
        if (p.codes) throw new AccountError("Two-step sign-in is on already.");
        const app = unseal(secret, p.id, setup);
        if (!app) throw new AccountError("Start setting it up again.");
        const last = stepOf(app, code.replace(/\s/g, ""), now(), 0);
        if (!last) throw new AccountError("That code isn't right. Check that your phone's clock is, and try the next code.");
        const { codes, kept } = newRecovery(p.id);
        p.codes = { secret: setup, last, recovery: kept };
        p.epoch = newEpoch();
        return { cookie: token(p, "people"), recovery: codes };
      }),
    newRecoveryCodes: (session, password) =>
      confirmed(session, password, (p) => {
        if (!p.codes) throw new AccountError("Two-step sign-in is off.");
        const { codes, kept } = newRecovery(p.id);
        p.codes.recovery = kept;
        return codes;
      }),
    turnOffCodes: (session, password) =>
      confirmed(session, password, (p) => {
        p.codes = undefined;
        p.epoch = newEpoch();
        return token(p, "people");
      }),

    accounts(session) {
      mustBeAdmin(session);
      return all().map((p) => ({ ...member(p), codes: !!p.codes }));
    },
    async add(session, input) {
      mustBeAdmin(session);
      const added = await addPerson(file, input);
      took(added.people);
      return { user: member(added.person).user, password: added.password };
    },
    edit: (session, id, input) =>
      update((list) => {
        mustBeAdmin(session, list);
        const p = find(list, id);
        if (input.name !== undefined) p.name = cleanName(input.name);
        if (input.email !== undefined) p.email = cleanEmail(list, input.email, p);
        if (input.role !== undefined) p.role = cleanRole(input.role);
      }),
    async resetPassword(session, id) {
      mustBeAdmin(session);
      const password = newPassword();
      const hash = await hashPassword(password);
      another(session, id, (p) => void (p.password = hash));
      return password;
    },
    removeCodes: (session, id) =>
      another(session, id, (p) => {
        p.codes = undefined;
        p.epoch = newEpoch();
      }),
    remove: (session, id) =>
      another(session, id, (p, list) => {
        list.splice(list.indexOf(p), 1);
        return p.picture ?? null;
      }),
  };
}
