import { ModuleRegistry } from "@platform/core";
import { describe, expect, it } from "vitest";
import { docketModule } from "../src/module";

describe("docket module manifest", () => {
  it("registers with the platform under /docket", () => {
    const registry = new ModuleRegistry().register(docketModule);
    expect(registry.nav()).toEqual([
      { label: "Responses", href: "/docket/responses" },
      { label: "Forms", href: "/docket" },
    ]);
    expect(docketModule.usageMetrics).toContain("responses");
  });
});
