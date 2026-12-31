import { describe, expect, it, vi } from "vitest";
import { AccessDenied, AccountError, DEV_WORKSPACE_ID, createDevAuth, devMembers } from "../src";

const secret = "x".repeat(32);
const auth = createDevAuth({ secret, members: devMembers, env: "development" });

describe("dev auth stand-in", () => {
  it("signs in seeded users and reads the cookie back", () => {
    const cookie = auth.signIn("usr_dev_maria");
    expect(auth.sessionFromCookie(cookie)).toEqual({ user: devMembers[0]!.user, workspaceId: DEV_WORKSPACE_ID });
  });

  it("rejects missing, malformed and forged cookies", () => {
    const cookie = auth.signIn("usr_dev_lena");
    for (const bad of [undefined, "", "nodot", ".sig", cookie.replace("lena", "maria"), `${cookie}x`, `usr_ghost.${cookie.split(".")[1]}`]) {
      expect(auth.sessionFromCookie(bad)).toBe(null);
    }
    const other = createDevAuth({ secret: "y".repeat(32), members: devMembers, env: "test" });
    expect(other.sessionFromCookie(cookie)).toBe(null);
  });

  it("checks workspace roles", () => {
    const lena = auth.sessionFromCookie(auth.signIn("usr_dev_lena"));
    const maria = auth.sessionFromCookie(auth.signIn("usr_dev_maria"));
    expect(auth.requireWorkspaceRole(lena, DEV_WORKSPACE_ID, "viewer").role).toBe("viewer");
    expect(() => auth.requireWorkspaceRole(lena, DEV_WORKSPACE_ID, "editor")).toThrow(AccessDenied);
    expect(auth.requireWorkspaceRole(maria, DEV_WORKSPACE_ID, "admin").role).toBe("admin");
    expect(() => auth.requireWorkspaceRole(maria, "wsp_other", "viewer")).toThrow(/access/);
    expect(() => auth.requireWorkspaceRole(null, DEV_WORKSPACE_ID, "viewer")).toThrow(/Sign in/);
  });

  it("lists members and refuses unknown users", () => {
    expect(auth.listWorkspaceMembers(DEV_WORKSPACE_ID)).toHaveLength(3);
    expect(auth.listWorkspaceMembers("wsp_other")).toEqual([]);
    expect(() => auth.signIn("usr_ghost")).toThrow(/No seeded user/);
  });

  it("won't run in production or with a short secret", () => {
    expect(() => createDevAuth({ secret, members: devMembers, env: "production" })).toThrow(/production/);
    expect(() => createDevAuth({ secret: "short", members: devMembers, env: "test" })).toThrow(/32/);
    expect(() => createDevAuth({ secret, members: devMembers })).not.toThrow();
    expect(() => createDevAuth({ secret, members: devMembers, env: "production", allowInProduction: true })).not.toThrow();
  });
});

it("its errors are known by name, as a build has several copies of each class", async () => {
  vi.resetModules();
  const copy = await import("../src");
  expect(copy.AccessDenied).not.toBe(AccessDenied);
  expect(new copy.AccessDenied("No.")).toBeInstanceOf(AccessDenied);
  expect(new copy.AccountError("No.")).toBeInstanceOf(AccountError);
  expect(new copy.AccountError("No.")).not.toBeInstanceOf(AccessDenied);
  expect(new Error("No.")).not.toBeInstanceOf(AccessDenied);
});
