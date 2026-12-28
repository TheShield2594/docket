import { describe, expect, it } from "vitest";
import { canParentTask, taskProgress } from "../src/tasks";
import { formatRepeatRule, nextDueOn, normalizeRepeatRule, parseRepeatRule } from "../src/tasks";

describe("repeat rules", () => {
  it("parses stored and natural forms", () => {
    expect(parseRepeatRule("daily")).toEqual({ frequency: "daily", interval: 1 });
    expect(parseRepeatRule("weekdays")).toEqual({ frequency: "weekdays", interval: 1 });
    expect(parseRepeatRule("weekly:2")).toEqual({ frequency: "weekly", interval: 2 });
    expect(parseRepeatRule("Every 2 weeks")).toEqual({ frequency: "weekly", interval: 2 });
    expect(parseRepeatRule("every day")).toEqual({ frequency: "daily", interval: 1 });
    expect(parseRepeatRule("every month")).toEqual({ frequency: "monthly", interval: 1 });
    expect(parseRepeatRule("every 3 months")).toEqual({ frequency: "monthly", interval: 3 });
    expect(parseRepeatRule("every year")).toEqual({ frequency: "yearly", interval: 1 });
    expect(parseRepeatRule("fortnightly")).toBeNull();
    expect(parseRepeatRule("weekdays:2")).toBeNull();
    expect(parseRepeatRule("every 0 days")).toBeNull();
    expect(parseRepeatRule("")).toBeNull();
    expect(parseRepeatRule(null)).toBeNull();
  });

  it("normalises and describes rules", () => {
    expect(normalizeRepeatRule("every 2 weeks")).toBe("weekly:2");
    expect(normalizeRepeatRule("weekdays")).toBe("weekdays");
    expect(normalizeRepeatRule({ frequency: "daily", interval: 1 })).toBe("daily");
    expect(normalizeRepeatRule("nope")).toBeNull();
    expect(formatRepeatRule("daily")).toBe("Every day");
    expect(formatRepeatRule("weekdays")).toBe("Every weekday");
    expect(formatRepeatRule("weekly:2")).toBe("Every 2 weeks");
    expect(formatRepeatRule({ frequency: "monthly", interval: 3 })).toBe("Every 3 months");
    expect(formatRepeatRule("yearly")).toBe("Every year");
    expect(formatRepeatRule(null)).toBe("");
  });

  it("works out the next due date without being pulled off by clocks changing", () => {
    expect(nextDueOn("2026-12-28", "daily", "2026-12-28")).toBe("2026-12-29");
    expect(nextDueOn("2026-03-07", "daily", "2026-03-07")).toBe("2026-03-08");
    expect(nextDueOn("2026-03-08", "daily", "2026-03-08")).toBe("2026-03-09");
    expect(nextDueOn("2026-12-20", "daily", "2026-12-28")).toBe("2026-12-29");
    expect(nextDueOn(null, "daily", "2026-12-28")).toBe("2026-12-29");
    expect(nextDueOn("2027-01-05", "daily", "2026-12-28")).toBe("2027-01-06");
  });

  it("handles weekdays, weekly intervals, months and leap years", () => {
    expect(nextDueOn("2026-12-24", "weekdays", "2026-12-24")).toBe("2026-12-25");
    expect(nextDueOn("2026-12-25", "weekdays", "2026-12-25")).toBe("2026-12-28");
    expect(nextDueOn("2026-12-18", "weekdays", "2026-12-28")).toBe("2026-12-29");
    expect(nextDueOn("2026-12-28", "weekly", "2026-12-28")).toBe("2027-01-04");
    expect(nextDueOn("2026-12-28", "weekly:2", "2026-12-28")).toBe("2027-01-11");
    expect(nextDueOn("2026-01-31", "monthly", "2026-01-31")).toBe("2026-02-28");
    expect(nextDueOn("2026-01-31", "monthly", "2026-02-28")).toBe("2026-03-31");
    expect(nextDueOn("2026-01-31", "monthly:2", "2026-01-31")).toBe("2026-03-31");
    expect(nextDueOn("2024-02-29", "yearly", "2024-02-29")).toBe("2025-02-28");
    expect(nextDueOn("2024-02-29", "yearly", "2025-02-28")).toBe("2026-02-28");
    expect(nextDueOn("2024-02-29", "yearly", "2027-02-28")).toBe("2028-02-29");
    expect(nextDueOn("2026-12-28", "bogus", "2026-12-28")).toBeNull();
  });

  it("catches up on old recurrences without caps, keeping the series anchor", () => {
    expect(nextDueOn("1999-08-12", "daily", "2026-12-28")).toBe("2026-12-29");
    expect(nextDueOn("2022-01-03", "weekdays", "2026-12-28")).toBe("2026-12-29");
    expect(nextDueOn("2026-02-28", "monthly", "2026-02-28", "2026-01-31")).toBe("2026-03-31");
    expect(nextDueOn("2025-02-28", "yearly", "2025-02-28", "2024-02-29")).toBe("2026-02-28");
    expect(nextDueOn("2027-02-28", "yearly", "2027-02-28", "2024-02-29")).toBe("2028-02-29");
  });
});

describe("task hierarchy", () => {
  const tree = [
    { id: "a", parentId: null },
    { id: "b", parentId: "a" },
    { id: "c", parentId: "b" },
    { id: "d", parentId: null },
  ];

  it("keeps nesting to three levels and refuses cycles", () => {
    expect(canParentTask("x", null, tree)).toBe(true);
    expect(canParentTask(null, "a", tree)).toBe(true);
    expect(canParentTask(null, "c", tree)).toBe(false);
    expect(canParentTask("d", "b", tree)).toBe(true);
    expect(canParentTask("d", "c", tree)).toBe(false);
    expect(canParentTask("b", "d", tree)).toBe(true);
    expect(canParentTask("b", "c", tree)).toBe(false);
    expect(canParentTask("a", "b", tree)).toBe(false);
    expect(canParentTask("a", "a", tree)).toBe(false);
    expect(canParentTask(null, "missing", tree)).toBe(false);
    expect(canParentTask("x", null, tree, 2)).toBe(true);
  });

  it("counts checklist progress", () => {
    expect(taskProgress([])).toEqual({ total: 0, done: 0, open: 0, percent: 0 });
    expect(taskProgress([{ status: "done" }, { status: "todo" }, { status: "cancelled" }])).toEqual({ total: 3, done: 2, open: 1, percent: 67 });
    expect(taskProgress([{ done: true }, { done: false }, null])).toEqual({ total: 2, done: 1, open: 1, percent: 50 });
  });
});
