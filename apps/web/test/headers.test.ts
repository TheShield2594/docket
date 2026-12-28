import { describe, expect, it } from "vitest";
import config from "../next.config";

describe("respondent privacy headers", () => {
  it("lock the respondent view to this server", async () => {
    const rules = await config.headers!();
    for (const source of ["/f/:path*", "/book/:path*", "/guest/:path*"]) {
      const csp = rules.find((r) => r.source === source)!.headers.find((h) => h.key === "Content-Security-Policy")!.value;
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      // No other origin may be named anywhere in the policy.
      expect(csp).not.toMatch(/https?:|\*/);
    }
  });

  it("send other sites no referrer and turn off tracking APIs everywhere", async () => {
    const all = (await config.headers!()).find((r) => r.source === "/:path*")!.headers;
    expect(all).toContainEqual({ key: "Referrer-Policy", value: "same-origin" });
    expect(all.find((h) => h.key === "Permissions-Policy")!.value).toContain("browsing-topics=()");
  });

  it("allow the camera, microphone and screen in calls, and nowhere else", async () => {
    const policies = (await config.headers!()).flatMap((r) => r.headers.filter((h) => h.key === "Permissions-Policy").map((h) => [r.source, h.value] as const));
    expect(policies.map(([source]) => source)).toEqual(["/:path*", "/call/:path*"]);
    for (const what of ["camera", "microphone", "display-capture"]) {
      expect(policies[0]![1]).toContain(`${what}=()`);
      expect(policies[1]![1]).toContain(`${what}=(self)`);
    }
  });

  it("let only this site frame its pages, and nobody frame the respondent view or a call", async () => {
    const framed = (await config.headers!()).flatMap((r) => r.headers.filter((h) => h.key === "X-Frame-Options").map((h) => [r.source, h.value]));
    expect(framed).toEqual([["/:path*", "SAMEORIGIN"], ["/f/:path*", "DENY"], ["/book/:path*", "DENY"], ["/guest/:path*", "DENY"], ["/p/:path*", "DENY"], ["/call/:path*", "DENY"]]);
  });
});
