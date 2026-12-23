import { describe, expect, it } from "vitest";
import config from "../next.config";

describe("respondent privacy headers", () => {
  it("lock the respondent view to this server", async () => {
    const rules = await config.headers!();
    const respondent = rules.find((r) => r.source === "/f/:path*")!;
    const csp = respondent.headers.find((h) => h.key === "Content-Security-Policy")!.value;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    // No other origin may be named anywhere in the policy.
    expect(csp).not.toMatch(/https?:|\*/);
  });

  it("send no referrer and turn off tracking APIs everywhere", async () => {
    const all = (await config.headers!()).find((r) => r.source === "/:path*")!.headers;
    expect(all).toContainEqual({ key: "Referrer-Policy", value: "no-referrer" });
    expect(all.find((h) => h.key === "Permissions-Policy")!.value).toContain("browsing-topics=()");
  });

  it("let nothing be framed but a file's preview, and that only by this site", async () => {
    const framed = (await config.headers!()).flatMap((r) => r.headers.filter((h) => h.key === "X-Frame-Options").map((h) => [r.source, h.value]));
    expect(framed).toEqual([["/:path*", "DENY"], ["/api/files/:id", "SAMEORIGIN"]]);
  });
});
