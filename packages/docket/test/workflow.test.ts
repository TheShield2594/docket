import { describe, expect, it } from "vitest";
import { decisionProblem, docketGroup } from "../src/schema";
import { form } from "./helpers";

const base = { state: "submitted" as const, status: "in_review", outcome: null, closedAt: null };

describe("docketGroup", () => {
  it("is null while the response is still being filled in", () => {
    expect(docketGroup({ ...base, state: "partial", status: null })).toBe(null);
  });

  it("uses the open stage until there is an outcome", () => {
    expect(docketGroup(base)).toBe("in_review");
    expect(docketGroup({ ...base, status: "new" })).toBe("new");
  });

  it("groups decided responses together, whatever their stage", () => {
    expect(docketGroup({ ...base, outcome: "rejected" })).toBe("decided");
  });

  it("puts closed responses in closed but keeps the outcome on the record", () => {
    const r = { ...base, outcome: "approved", closedAt: "2026-12-12T10:00:00Z" };
    expect(docketGroup(r)).toBe("closed");
    expect(r.outcome).toBe("approved");
    expect(docketGroup({ ...base, closedAt: "2026-12-12T10:00:00Z" })).toBe("closed");
  });
});

describe("decisionProblem", () => {
  const docket = form([]).settings.docket;

  it("allows a known outcome that needs no reason", () => {
    expect(decisionProblem(docket, "approved", null)).toBe(null);
  });

  it("requires a non-blank reason for rejecting by default", () => {
    expect(decisionProblem(docket, "rejected", undefined)).toBe('A reason is required to record "rejected".');
    expect(decisionProblem(docket, "rejected", "   ")).toBe('A reason is required to record "rejected".');
    expect(decisionProblem(docket, "rejected", "Income above the limit.")).toBe(null);
  });

  it("rejects outcomes the form doesn't define", () => {
    expect(decisionProblem(docket, "done", "x")).toBe('"done" isn\'t one of this form\'s outcomes.');
  });
});
