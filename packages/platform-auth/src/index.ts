/**
 * @platform/auth: who is signed in, and what they may do in a workspace.
 *
 * STAND-IN: `createDevAuth` signs a cookie naming one of a few seeded users,
 * so you can switch between people while developing (e.g. to try assigning a
 * response). It refuses to start in production, where people sign in with a
 * password (see people.ts). Modules depend only on the `Auth` interface.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createPeopleAuth, type Clock, type PeopleAuth } from "./people";

export * from "./people";
export { newPassword } from "./codes";

export type Role = "viewer" | "editor" | "admin";

export interface User {
  id: string;
  name: string;
  email: string;
  /** Which picture of them to show, if they've added one. */
  picture?: string | undefined;
}

export interface Member {
  user: User;
  workspaceId: string;
  role: Role;
}

export interface Session {
  user: User;
  /** Which sign-in of theirs this is, where those are told apart. */
  id?: string | undefined;
  /** The workspace the person is working in. Forms belong to workspaces, never to a person. */
  workspaceId: string;
}

/**
 * A production build has a copy of these in each bundle, while who's signed in is kept once for all of
 * them. So one is told by its name: by its class, a route wouldn't know one thrown by another's copy.
 */
const isNamed = (e: unknown, name: string) => e instanceof Error && e.name === name;

export class AccessDenied extends Error {
  override name = "AccessDenied";
  static override [Symbol.hasInstance](e: unknown): boolean {
    return isNamed(e, "AccessDenied");
  }
}

/** Something someone asked for about an account that can't be done, in words for them. */
export class AccountError extends Error {
  override name = "AccountError";
  static override [Symbol.hasInstance](e: unknown): boolean {
    return isNamed(e, "AccountError");
  }
}

export interface Auth {
  /** The session for a session-cookie value, or null if it's missing, forged or for an unknown user. */
  sessionFromCookie(value: string | undefined): Session | null;
  /** Throws `AccessDenied` unless the user has at least `role` in the workspace. */
  requireWorkspaceRole(session: Session | null, workspaceId: string, role: Role): Member;
  /** Everyone in a workspace, for the assignee picker. */
  listWorkspaceMembers(workspaceId: string): Member[];
  /** The name of someone who is or was in a workspace, for what they did there. Null if it isn't known. */
  nameOf(workspaceId: string, userId: string): string | null;
  /** How someone wants times written, for what is sent to them. 12 hours unless they've chosen otherwise. */
  clockOf(userId: string): Clock;
}

export const RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };

export const SESSION_COOKIE = "platform_session";

export interface DevAuthOptions {
  /** At least 32 characters; signs the cookie. */
  secret: string;
  members: Member[];
  /** Defaults to `process.env.NODE_ENV`. The stand-in refuses to run in production… */
  env?: string | undefined;
  /** …unless this is set, for a local trial of a production build. Never on a server others can reach. */
  allowInProduction?: boolean;
}

export interface DevAuth extends Auth {
  /** The cookie value that signs in `userId` (dev only: there's no password). */
  signIn(userId: string): string;
}

export function createDevAuth(options: DevAuthOptions): DevAuth {
  const env = "env" in options ? options.env : process.env.NODE_ENV;
  if (env === "production" && !options.allowInProduction) throw new Error("The development sign-in stand-in can't run in production. Set PLATFORM_PEOPLE_FILE: see docs/docker.md.");
  if (options.secret.length < 32) throw new Error("The session secret must be at least 32 characters.");

  const sign = (userId: string) => createHmac("sha256", options.secret).update(userId).digest("base64url");
  const membersOf = (userId: string) => options.members.filter((m) => m.user.id === userId);

  return {
    signIn(userId) {
      if (membersOf(userId).length === 0) throw new Error(`No seeded user "${userId}".`);
      return `${userId}.${sign(userId)}`;
    },

    sessionFromCookie(value) {
      if (!value) return null;
      const cut = value.lastIndexOf(".");
      if (cut <= 0) return null;
      const userId = value.slice(0, cut);
      const given = Buffer.from(value.slice(cut + 1));
      const expected = Buffer.from(sign(userId));
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      const first = membersOf(userId)[0];
      return first ? { user: first.user, workspaceId: first.workspaceId } : null;
    },

    requireWorkspaceRole(session, workspaceId, role) {
      if (!session) throw new AccessDenied("Sign in to continue.");
      const member = options.members.find((m) => m.user.id === session.user.id && m.workspaceId === workspaceId);
      if (!member || RANK[member.role] < RANK[role]) throw new AccessDenied("You don't have access to this workspace.");
      return member;
    },

    listWorkspaceMembers(workspaceId) {
      return options.members.filter((m) => m.workspaceId === workspaceId);
    },

    nameOf: (workspaceId, userId) => options.members.find((m) => m.workspaceId === workspaceId && m.user.id === userId)?.user.name ?? null,

    clockOf: () => "12",
  };
}

/** People from a file if there's a setting for one, and otherwise the stand-in. The same for the web app and the worker. */
export function authFromEnv(env: Record<string, string | undefined>): PeopleAuth | DevAuth {
  const secret = env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET isn't set.");
  if (env.PLATFORM_PEOPLE_FILE) return createPeopleAuth({ secret, file: env.PLATFORM_PEOPLE_FILE });
  return createDevAuth({ secret, members: devMembers, env: env.NODE_ENV, allowInProduction: env.PLATFORM_DEV_AUTH === "allow" });
}

/** Seeded people for development: one workspace with a caseworker team. */
export const DEV_WORKSPACE_ID = "wsp_dev";
export const devMembers: Member[] = [
  { user: { id: "usr_dev_maria", name: "Maria Okonkwo", email: "maria@example.test" }, workspaceId: DEV_WORKSPACE_ID, role: "admin" },
  { user: { id: "usr_dev_james", name: "James Reyes", email: "james@example.test" }, workspaceId: DEV_WORKSPACE_ID, role: "editor" },
  { user: { id: "usr_dev_lena", name: "Lena Park", email: "lena@example.test" }, workspaceId: DEV_WORKSPACE_ID, role: "viewer" },
];
