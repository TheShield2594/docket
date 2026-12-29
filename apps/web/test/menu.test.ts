import { BASIC_APPS } from "@platform/auth";
import { docketModule } from "@platform/docket/module";
import { teamModules } from "@platform/team/modules";
import { describe, expect, it } from "vitest";
import { buildPaletteGroups, flattenGroups } from "../lib/command-palette";
import { isApplePhone, needsInstall } from "../lib/install";
import { APPS, chosenApps, hiddenHrefs, isHidden, isShown } from "../lib/menu";

describe("the apps in someone's menu", () => {
  it("can all be hidden", () => {
    const hidden = hiddenHrefs([]);
    for (const m of [...teamModules, docketModule]) {
      expect(APPS.map((a) => a.id)).toContain(m.id);
      for (const n of m.nav) expect(isHidden(n.href, hidden)).toBe(true);
    }
    expect(BASIC_APPS.every((id) => APPS.some((a) => a.id === id))).toBe(true);
  });
  it("are all of them until someone chooses", () => {
    expect([hiddenHrefs(undefined), isShown(undefined, "chat"), isShown(["tasks"], "chat")]).toEqual([[], true, false]);
    expect(chosenApps(APPS.map((a) => a.id))).toBeUndefined();
    expect(chosenApps(["notes", "tasks", "made-up"])).toEqual(["tasks", "notes"]);
  });
  it("keep what's hidden out of the palette, and only that", () => {
    const hidden = hiddenHrefs(BASIC_APPS);
    const hrefs = (q: string, h: string[]) => flattenGroups(buildPaletteGroups(q, [], true, [], h)).map((i) => i.href);
    expect(hrefs("", hidden)).toEqual(expect.arrayContaining(["/tasks", "/tasks/new", "/notes", "/calendar", "/settings/menu"]));
    for (const gone of ["/contacts", "/contacts/companies", "/mail", "/docket/responses", "/mail/new"]) {
      expect(hrefs("", hidden)).not.toContain(gone);
      expect(hrefs("", [])).toContain(gone);
    }
    // Looking for something that's hidden says where to turn it on.
    expect(hrefs("databases", hidden)).toContain("/settings/menu");
    expect(hrefs("milk", ["/tasks"])).toEqual([]);
    expect(isHidden("/tasks/github", hidden)).toBe(true);
    expect(isHidden("/tasks/abc", hidden)).toBe(false);
    // Pull requests are chosen apart from tasks.
    expect([isHidden("/tasks/github", ["/tasks"]), isHidden("/tasks/new", ["/tasks"])]).toEqual([false, true]);
    const prompts = [{ id: "p1", name: "Sum up", shared: false }];
    expect(flattenGroups(buildPaletteGroups("", [], true, prompts, hidden)).map((i) => i.href)).not.toContain("/assistant?prompt=p1");
    expect(isHidden("/notes?new=1", ["/notes"])).toBe(true);
  });
});

describe("notifications on an iPhone", () => {
  const phone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  it("need the Home Screen, there and on an iPad", () => {
    expect(needsInstall({ userAgent: phone, touchPoints: 5, standalone: false })).toBe(true);
    expect(needsInstall({ userAgent: phone, touchPoints: 5, standalone: true })).toBe(false);
    expect(needsInstall({ userAgent: mac, touchPoints: 5, standalone: false })).toBe(true);
    expect(isApplePhone({ userAgent: mac, touchPoints: 0 })).toBe(false);
    expect(needsInstall({ userAgent: "Mozilla/5.0 (Linux; Android 16)", touchPoints: 5, standalone: false })).toBe(false);
  });
});
