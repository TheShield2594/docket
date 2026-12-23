import { describe, expect, it } from "vitest";
import {
  assignableIds,
  chooseTargets,
  closeIntent,
  stepActive,
  toggleSelected,
  triageAction,
  type TriageTargetRow,
} from "../lib/triage";

const rows: TriageTargetRow[] = [
  { id: "a", closed: false, assigneeId: null },
  { id: "b", closed: true, assigneeId: "usr_me" },
  { id: "c", closed: false, assigneeId: "usr_me" },
];

describe("Docket inbox triage keys", () => {
  const base = { canEdit: true, hasRows: true, hasSelection: false };

  it("maps j/k/o/x and the extra bulk keys", () => {
    expect(triageAction("j", base)).toBe("next");
    expect(triageAction("k", base)).toBe("prev");
    expect(triageAction("o", base)).toBe("open");
    expect(triageAction("Enter", base)).toBe("open");
    expect(triageAction("x", base)).toBe("toggle");
    expect(triageAction("e", base)).toBe("close");
    expect(triageAction("a", base)).toBe("assign");
    expect(triageAction("?", base)).toBe("help");
    expect(triageAction("Escape", { ...base, hasSelection: true })).toBe("clear");
    expect(triageAction("Escape", base)).toBeNull();
  });

  it("does nothing when empty or read-only for edit actions", () => {
    const empty = { canEdit: true, hasRows: false, hasSelection: false };
    expect(triageAction("j", empty)).toBeNull();
    expect(triageAction("k", empty)).toBeNull();
    expect(triageAction("o", empty)).toBeNull();
    expect(triageAction("x", empty)).toBeNull();
    expect(triageAction("?", empty)).toBe("help");
    const viewer = { canEdit: false, hasRows: true, hasSelection: true };
    expect(triageAction("j", viewer)).toBe("next");
    expect(triageAction("x", viewer)).toBeNull();
    expect(triageAction("e", viewer)).toBeNull();
    expect(triageAction("a", viewer)).toBeNull();
    expect(triageAction("z", base)).toBeNull();
  });
});

describe("Docket inbox triage state helpers", () => {
  it("steps an active row within bounds", () => {
    expect(stepActive(-1, 3, "next")).toBe(0);
    expect(stepActive(-1, 3, "prev")).toBe(0);
    expect(stepActive(0, 3, "next")).toBe(1);
    expect(stepActive(2, 3, "next")).toBe(2);
    expect(stepActive(0, 3, "prev")).toBe(0);
    expect(stepActive(5, 3, "prev")).toBe(0);
    expect(stepActive(0, 0, "next")).toBe(-1);
  });

  it("toggles selection without duplicates", () => {
    expect(toggleSelected([], "a")).toEqual(["a"]);
    expect(toggleSelected(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleSelected(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleSelected(["a"], "a", true)).toEqual(["a"]);
    expect(toggleSelected(["a"], "b", false)).toEqual(["a"]);
  });

  it("uses selected rows when present, otherwise the active row", () => {
    expect(chooseTargets(rows, "a", ["c"]).map((r) => r.id)).toEqual(["c"]);
    expect(chooseTargets(rows, "a", []).map((r) => r.id)).toEqual(["a"]);
    expect(chooseTargets(rows, "a", ["missing"]).map((r) => r.id)).toEqual(["a"]);
    expect(chooseTargets(rows, null, [])).toEqual([]);
  });

  it("closes open targets and reopens when every chosen row is closed", () => {
    expect(closeIntent([])).toBeNull();
    expect(closeIntent([rows[0]!])).toEqual({ action: "close", ids: ["a"] });
    expect(closeIntent([rows[1]!])).toEqual({ action: "reopen", ids: ["b"] });
    expect(closeIntent([rows[0]!, rows[1]!, rows[2]!])).toEqual({ action: "close", ids: ["a", "c"] });
  });

  it("assigns only rows not already assigned to the current person", () => {
    expect(assignableIds(rows, "usr_me")).toEqual(["a"]);
    expect(assignableIds(rows, "usr_other")).toEqual(["a", "b", "c"]);
  });
});
