/**
 * Signing in with an email address and a password, for people listed in a file.
 * For running this on a server of your own, for one workspace. Passwords are kept
 * only as scrypt hashes. The file is changed with `scripts/people.ts`, and read
 * again when it changes, so taking someone out ends their sessions within seconds.
 */
import { createHmac, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { AccessDenied, RANK, type Auth, type Member, type Role } from "./index";

export const WORKSPACE_ID = "wsp_main";
export const SESSION_DAYS = 14;
/** How long a change to the file can go unnoticed. */
const LOOK_EVERY = 2000;

export interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** `scrypt$salt$hash`. */
  password: string;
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
  const ok = Array.isArray(people) && people.every((p) => [p.id, p.name, p.email, p.password].every((x) => typeof x === "string" && x) && /^usr_\w+$/.test(p.id) && Object.hasOwn(RANK, p.role));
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

export interface PeopleAuth extends Auth {
  /** The cookie for whoever these belong to, or null. Takes as long either way. */
  signIn(email: string, password: string): Promise<string | null>;
  /** Whether there's anyone who could sign in. */
  hasPeople(): boolean;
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

  /** Covers the password's hash, so a new password ends the sessions made with the old one. */
  const sign = (p: Person, until: string) => createHmac("sha256", secret).update(["people", p.id, until, p.password].join("\n")).digest("base64url");
  const member = (p: Person): Member => ({ user: { id: p.id, name: p.name, email: p.email }, workspaceId: WORKSPACE_ID, role: p.role });
  let nobody: Promise<string> | undefined;

  return {
    hasPeople: () => all().length > 0,

    async signIn(email, password) {
      const p = all().find((x) => x.email.toLowerCase() === email.trim().toLowerCase());
      const right = await matches(password.slice(0, 1000), p?.password ?? (await (nobody ??= hashPassword(randomBytes(16).toString("hex")))));
      if (!p || !right) return null;
      const until = String(now() + SESSION_DAYS * 86_400_000);
      return `${p.id}.${until}.${sign(p, until)}`;
    },

    sessionFromCookie(value) {
      const [id, until, given, ...more] = value?.split(".") ?? [];
      const p = id ? all().find((x) => x.id === id) : undefined;
      if (!p || !until || !given || more.length || !(Number(until) > now())) return null;
      const [a, b] = [Buffer.from(given), Buffer.from(sign(p, until))];
      return a.length === b.length && timingSafeEqual(a, b) ? { user: member(p).user, workspaceId: WORKSPACE_ID } : null;
    },

    requireWorkspaceRole(session, workspaceId, role) {
      if (!session) throw new AccessDenied("Sign in to continue.");
      const p = workspaceId === WORKSPACE_ID ? all().find((x) => x.id === session.user.id) : undefined;
      if (!p || RANK[p.role] < RANK[role]) throw new AccessDenied("You don't have access to this workspace.");
      return member(p);
    },

    listWorkspaceMembers: (workspaceId) => (workspaceId === WORKSPACE_ID ? all().map(member) : []),
  };
}
