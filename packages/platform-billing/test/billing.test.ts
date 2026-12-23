import { describe, expect, it } from "vitest";
import { createMemoryBilling } from "../src";

describe("memory billing stand-in", () => {
  it("is active with no limits by default", async () => {
    const billing = createMemoryBilling();
    expect(await billing.getEntitlement("wsp_a", "docket")).toEqual({ active: true, limits: {} });
    expect(await billing.recordUsage("wsp_a", "docket", "responses")).toEqual({ used: 1, overLimit: false });
  });

  it("reports going over a limit without refusing anything", async () => {
    const billing = createMemoryBilling({ limits: { "docket.responses": 2, "other.things": 5 } });
    expect(await billing.getEntitlement("wsp_a", "docket")).toEqual({ active: true, limits: { responses: 2 } });
    const results = [];
    for (let i = 0; i < 3; i++) results.push(await billing.recordUsage("wsp_a", "docket", "responses"));
    expect(results.map((r) => r.overLimit)).toEqual([false, false, true]);
    expect(await billing.recordUsage("wsp_b", "docket", "responses", 2)).toEqual({ used: 2, overLimit: false });
  });

  it("takes usage back, never below zero", async () => {
    const billing = createMemoryBilling({ limits: { "files.storage_bytes": 10 } });
    expect(await billing.recordUsage("w", "files", "storage_bytes", 12)).toEqual({ used: 12, overLimit: true });
    expect(await billing.releaseUsage("w", "files", "storage_bytes", 5)).toEqual({ used: 7, overLimit: false });
    expect(await billing.releaseUsage("w", "files", "storage_bytes", 50)).toEqual({ used: 0, overLimit: false });
    await expect(billing.releaseUsage("w", "files", "storage_bytes", -1)).rejects.toThrow(/non-negative/);
  });

  it("rejects negative amounts", async () => {
    await expect(createMemoryBilling().recordUsage("w", "docket", "responses", -1)).rejects.toThrow(/non-negative/);
  });
});
