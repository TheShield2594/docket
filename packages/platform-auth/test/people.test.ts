import { mkdtempSync, rmSync, statSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { AccessDenied, authFromEnv, createPeopleAuth, hashPassword, readPeople, SESSION_DAYS, WORKSPACE_ID, writePeople, type PeopleAuth, type Person } from "../src";
import { base32, codeAt } from "../src/codes";

// Hashing a password is slow on purpose, and slower beside other tests.
vi.setConfig({ testTimeout: 30_000 });

const dir = mkdtempSync(join(tmpdir(), "people-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const secret = "x".repeat(32);
const ada: Person = { id: "usr_ada", name: "Ada", email: "Ada@example.test", role: "admin", password: await hashPassword("correct horse") };
const bo: Person = { id: "usr_bo", name: "Bo", email: "bo@example.test", role: "viewer", password: await hashPassword("battery") };
let n = 0;
/** Signs in someone who doesn't use codes. */
const cookieOf = async (auth: PeopleAuth, email: string, password: string) => {
  const done = await auth.signIn(email, password);
  return done && "cookie" in done ? done.cookie : null;
};
const make = (people?: Person[]) => {
  const file = join(dir, `${++n}`, "people.json");
  if (people) writePeople(file, people);
  let clock = 1_800_000_000_000;
  return { file, auth: createPeopleAuth({ secret, file, now: () => clock }), pass: (ms: number) => void (clock += ms) };
};

describe("people in a file", () => {
  it("sign in with their own password", async () => {
    const { auth } = make([ada, bo]);
    const cookie = await cookieOf(auth, " ada@EXAMPLE.test ", "correct horse");
    const s = auth.sessionFromCookie(cookie!);
    expect(s).toEqual({ user: { id: "usr_ada", name: "Ada", email: "Ada@example.test" }, workspaceId: WORKSPACE_ID });
    expect(auth.requireWorkspaceRole(s, WORKSPACE_ID, "admin").role).toBe("admin");
    for (const [email, password] of [["ada@example.test", "battery"], ["ada@example.test", ""], ["x@example.test", "correct horse"], ["", ""]] as const) expect(await cookieOf(auth, email, password)).toBe(null);
    const b = auth.sessionFromCookie((await cookieOf(auth, "bo@example.test", "battery"))!);
    expect(() => auth.requireWorkspaceRole(b, WORKSPACE_ID, "editor")).toThrow("access");
    expect(() => auth.requireWorkspaceRole(b, "wsp_other", "viewer")).toThrow("access");
    expect(() => auth.requireWorkspaceRole(null, WORKSPACE_ID, "viewer")).toThrow("Sign in");
    expect(auth.listWorkspaceMembers(WORKSPACE_ID)).toHaveLength(2);
    expect(JSON.stringify(auth.listWorkspaceMembers(WORKSPACE_ID))).not.toContain("scrypt");
  });

  it("can't be anyone else, or stay in for ever", async () => {
    const { auth, pass } = make([ada, bo]);
    const cookie = (await cookieOf(auth, "bo@example.test", "battery"))!;
    const [id, until, sig] = cookie.split(".");
    for (const bad of [undefined, "", "a.b", `usr_ada.${until}.${sig}`, `${id}.${Number(until) + 1}.${sig}`, `${id}.${until}.${sig}x`, `${cookie}.x`, `${id}.NaN.${sig}`]) expect(auth.sessionFromCookie(bad), bad).toBe(null);
    pass(SESSION_DAYS * 86_400_000 - 1);
    expect(auth.sessionFromCookie(cookie)).not.toBe(null);
    pass(2);
    expect(auth.sessionFromCookie(cookie)).toBe(null);
  });

  it("follow the file: new people, new passwords, and people taken out", async () => {
    const { auth, file, pass } = make();
    expect(auth.hasPeople()).toBe(false);
    expect(await cookieOf(auth, "ada@example.test", "correct horse")).toBe(null);
    writePeople(file, [ada, bo]);
    pass(3000);
    const a = (await cookieOf(auth, "ada@example.test", "correct horse"))!;
    const b = (await cookieOf(auth, "bo@example.test", "battery"))!;
    writePeople(file, [{ ...ada, password: bo.password }]);
    pass(3000);
    expect([auth.sessionFromCookie(a), auth.sessionFromCookie(b)]).toEqual([null, null]);
    expect(await cookieOf(auth, "ada@example.test", "battery")).not.toBe(null);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(file, "[{");
    pass(3000);
    expect(auth.listWorkspaceMembers(WORKSPACE_ID)).toHaveLength(1);
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
    expect(() => readPeople(file)).toThrow();
    expect(() => createPeopleAuth({ secret, file })).toThrow();
    writePeople(file, [ada, { ...bo, email: "ADA@example.test" }]);
    expect(() => readPeople(file)).toThrow("isn't a list of people");
  });

  it("have a file only its owner can read, with no passwords in it", () => {
    const { file } = make([ada]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("correct horse");
  });

  it("are used when there's a file, and the stand-in never in production", () => {
    expect("hasPeople" in authFromEnv({ SESSION_SECRET: secret, PLATFORM_PEOPLE_FILE: join(dir, "none.json"), NODE_ENV: "production" })).toBe(true);
    expect("hasPeople" in authFromEnv({ SESSION_SECRET: secret, NODE_ENV: "development" })).toBe(false);
    expect(() => authFromEnv({ SESSION_SECRET: secret, NODE_ENV: "production" })).toThrow("production");
  });
});

describe("codes", () => {
  it("are what RFC 6238 says", () => {
    const secret = Buffer.from("12345678901234567890");
    expect([59, 1111111109, 1234567890, 20000000000].map((t) => codeAt(secret, Math.floor(t / 30)))).toEqual(["287082", "081804", "005924", "353130"]);
    expect(base32(secret)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });
});

describe("an account", () => {
  const signedIn = async (people = [ada, bo]) => {
    const m = make(people);
    const s = (cookie: string | null) => m.auth.sessionFromCookie(cookie ?? undefined)!;
    const [a, b] = [await cookieOf(m.auth, "ada@example.test", "correct horse"), await cookieOf(m.auth, "bo@example.test", "battery")];
    return { ...m, a: a!, b: b!, ada: s(a), bo: s(b) };
  };
  /** A code from the app, which was given `text`. */
  const app = (text: string, at: number) => {
    const bits = [...text].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
    return codeAt(Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2))), Math.floor(at / 30_000));
  };
  const T = 1_800_000_000_000;

  it("has a password its owner can change, which ends other sessions", async () => {
    const { auth, a, ada } = await signedIn();
    await expect(auth.changePassword(ada, "wrong", "a new password")).rejects.toThrow("current password");
    await expect(auth.changePassword(ada, "correct horse", "short")).rejects.toThrow("at least");
    const next = await auth.changePassword(ada, "correct horse", "a new password");
    expect(auth.sessionFromCookie(a)).toBe(null);
    expect(auth.sessionFromCookie(next)?.user.id).toBe("usr_ada");
    expect(await auth.signIn("ada@example.test", "correct horse")).toBe(null);
    const last = auth.signOutOthers(ada);
    expect(auth.sessionFromCookie(next)).toBe(null);
    expect(auth.sessionFromCookie(last)?.user.id).toBe("usr_ada");
  });

  it("has a name and a picture", async () => {
    const { auth, a, ada, file } = await signedIn();
    auth.rename(ada, "  Ada\n<Lovelace> ");
    expect(auth.setPicture(ada, "pic_1")).toBe(null);
    expect(auth.sessionFromCookie(a)?.user).toEqual({ id: "usr_ada", name: "Ada Lovelace", email: "Ada@example.test", picture: "pic_1" });
    expect(readPeople(file)[0]!.name).toBe("Ada Lovelace");
    expect(auth.setPicture(ada, null)).toBe("pic_1");
    expect(() => auth.rename(ada, " ")).toThrow("name");
  });

  it("can take a code to sign in, each only once", async () => {
    const { auth, a, ada, bo, file, pass } = await signedIn();
    const { setup, secret: text, uri } = auth.offerCodes(ada);
    expect(uri).toContain(text);
    expect(auth.security(ada).codes).toBe(false);
    await expect(auth.turnOnCodes(ada, setup, app(text, T), "wrong")).rejects.toThrow("password");
    await expect(auth.turnOnCodes(ada, setup, app(text, T + 600_000), "correct horse")).rejects.toThrow("code isn't right");
    await expect(auth.turnOnCodes(bo, setup, app(text, T), "battery")).rejects.toThrow("again");
    const { cookie, recovery } = await auth.turnOnCodes(ada, setup, app(text, T), "correct horse");
    expect([auth.sessionFromCookie(a), auth.sessionFromCookie(cookie)?.user.id]).toEqual([null, "usr_ada"]);
    expect(readFileSync(file, "utf8")).not.toContain(text);
    expect(readFileSync(file, "utf8")).not.toContain(recovery[0]);

    const half = async () => {
      const r = await auth.signIn("ada@example.test", "correct horse");
      return r && "pending" in r ? r.pending : "";
    };
    const pending = await half();
    expect(auth.halfway(pending)).toBe("Ada@example.test");
    // Halfway in isn't in, and a session isn't halfway.
    expect(auth.sessionFromCookie(pending)).toBe(null);
    expect(auth.finishSignIn(cookie, app(text, T))).toBe(null);
    // The one used to turn it on.
    expect(auth.finishSignIn(pending, app(text, T))).toBe(null);
    pass(60_000);
    expect(auth.finishSignIn(pending, "000000")).toBe(null);
    const now = app(text, T + 60_000);
    expect(auth.sessionFromCookie(auth.finishSignIn(pending, `${now.slice(0, 3)} ${now.slice(3)}`)!)?.user.id).toBe("usr_ada");
    expect(auth.finishSignIn(pending, now)).toBe(null);
    expect(auth.finishSignIn(pending, recovery[3]!.toUpperCase())).not.toBe(null);
    expect(auth.finishSignIn(pending, recovery[3]!)).toBe(null);
    expect(auth.security(ada)).toEqual({ codes: true, recoveryLeft: 9 });
    pass(5 * 60_000);
    expect(auth.finishSignIn(pending, recovery[4]!)).toBe(null);

    const fresh = await auth.newRecoveryCodes(ada, "correct horse");
    expect(auth.finishSignIn(await half(), recovery[4]!)).toBe(null);
    expect(auth.finishSignIn(await half(), fresh[0]!)).not.toBe(null);
    await expect(auth.turnOffCodes(ada, "wrong")).rejects.toThrow("password");
    await auth.turnOffCodes(ada, "correct horse");
    expect(await cookieOf(auth, "ada@example.test", "correct horse")).not.toBe(null);
  });

  it("can be added, changed and removed by admins, and only by them", async () => {
    const { auth, ada, bo, b, a, file } = await signedIn();
    const cy = { name: "Cy", email: "cy@example.test", role: "editor" };
    await expect(auth.add(bo, cy)).rejects.toThrow(AccessDenied);
    expect(() => auth.accounts(bo)).toThrow(AccessDenied);
    expect(() => auth.edit(bo, "usr_bo", { role: "admin" })).toThrow(AccessDenied);
    await expect(auth.resetPassword(bo, "usr_ada")).rejects.toThrow(AccessDenied);
    expect(() => auth.removeCodes(bo, "usr_ada")).toThrow(AccessDenied);
    expect(() => auth.remove(bo, "usr_ada")).toThrow(AccessDenied);

    const { password, user } = await auth.add(ada, cy);
    expect(await cookieOf(auth, "cy@example.test", password)).not.toBe(null);
    expect(auth.accounts(ada).map((x) => [x.user.name, x.role, x.codes])).toEqual([["Ada", "admin", false], ["Bo", "viewer", false], ["Cy", "editor", false]]);
    await expect(auth.add(ada, { ...cy, email: "BO@example.test " })).rejects.toThrow("already");
    await expect(auth.add(ada, { ...cy, email: "new@example.test", role: "toString" })).rejects.toThrow("role");
    expect(() => auth.edit(ada, "usr_ada", { role: "viewer" })).toThrow("only admin");
    expect(auth.sessionFromCookie(a)).not.toBe(null);
    auth.edit(ada, "usr_bo", { name: "Beau", email: "beau@example.test", role: "admin" });
    expect(auth.requireWorkspaceRole(bo, WORKSPACE_ID, "admin").user).toMatchObject({ name: "Beau", email: "beau@example.test" });

    // Their own would get round being asked for the password they have.
    await expect(auth.resetPassword(ada, "usr_ada")).rejects.toThrow("That's you");
    expect(() => auth.remove(ada, "usr_ada")).toThrow("That's you");
    await auth.resetPassword(ada, "usr_bo");
    expect(auth.sessionFromCookie(b)).toBe(null);
    auth.remove(ada, user.id);
    expect(await auth.signIn("cy@example.test", password)).toBe(null);
    expect(readPeople(file)).toHaveLength(2);
  });

  it("isn't lost when two are changed at once, or when a lock is left behind", async () => {
    const { auth, ada, file } = await signedIn();
    await Promise.all([1, 2, 3].map((i) => auth.add(ada, { name: `P${i}`, email: `p${i}@example.test`, role: "viewer" })));
    expect(readPeople(file)).toHaveLength(5);
    writeFileSync(`${file}.lock`, "");
    utimesSync(`${file}.lock`, 1, 1);
    auth.rename(ada, "Still works");
    expect(readPeople(file)[0]!.name).toBe("Still works");
  });
});
