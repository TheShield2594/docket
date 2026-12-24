import { mkdtempSync, rmSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { authFromEnv, createPeopleAuth, hashPassword, readPeople, SESSION_DAYS, WORKSPACE_ID, writePeople, type Person } from "../src";

const dir = mkdtempSync(join(tmpdir(), "people-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const secret = "x".repeat(32);
const ada: Person = { id: "usr_ada", name: "Ada", email: "Ada@example.test", role: "admin", password: await hashPassword("correct horse") };
const bo: Person = { id: "usr_bo", name: "Bo", email: "bo@example.test", role: "viewer", password: await hashPassword("battery") };
let n = 0;
const make = (people?: Person[]) => {
  const file = join(dir, `${++n}`, "people.json");
  if (people) writePeople(file, people);
  let clock = 1_800_000_000_000;
  return { file, auth: createPeopleAuth({ secret, file, now: () => clock }), pass: (ms: number) => void (clock += ms) };
};

describe("people in a file", () => {
  it("sign in with their own password", async () => {
    const { auth } = make([ada, bo]);
    const cookie = await auth.signIn(" ada@EXAMPLE.test ", "correct horse");
    const s = auth.sessionFromCookie(cookie!);
    expect(s).toEqual({ user: { id: "usr_ada", name: "Ada", email: "Ada@example.test" }, workspaceId: WORKSPACE_ID });
    expect(auth.requireWorkspaceRole(s, WORKSPACE_ID, "admin").role).toBe("admin");
    for (const [email, password] of [["ada@example.test", "battery"], ["ada@example.test", ""], ["x@example.test", "correct horse"], ["", ""]] as const) expect(await auth.signIn(email, password)).toBe(null);
    const b = auth.sessionFromCookie((await auth.signIn("bo@example.test", "battery"))!);
    expect(() => auth.requireWorkspaceRole(b, WORKSPACE_ID, "editor")).toThrow("access");
    expect(() => auth.requireWorkspaceRole(b, "wsp_other", "viewer")).toThrow("access");
    expect(() => auth.requireWorkspaceRole(null, WORKSPACE_ID, "viewer")).toThrow("Sign in");
    expect(auth.listWorkspaceMembers(WORKSPACE_ID)).toHaveLength(2);
    expect(JSON.stringify(auth.listWorkspaceMembers(WORKSPACE_ID))).not.toContain("scrypt");
  });

  it("can't be anyone else, or stay in for ever", async () => {
    const { auth, pass } = make([ada, bo]);
    const cookie = (await auth.signIn("bo@example.test", "battery"))!;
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
    expect(await auth.signIn("ada@example.test", "correct horse")).toBe(null);
    writePeople(file, [ada, bo]);
    pass(3000);
    const a = (await auth.signIn("ada@example.test", "correct horse"))!;
    const b = (await auth.signIn("bo@example.test", "battery"))!;
    writePeople(file, [{ ...ada, password: bo.password }]);
    pass(3000);
    expect([auth.sessionFromCookie(a), auth.sessionFromCookie(b)]).toEqual([null, null]);
    expect(await auth.signIn("ada@example.test", "battery")).not.toBe(null);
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
