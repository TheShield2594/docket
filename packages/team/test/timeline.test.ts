import { describe, expect, it } from "vitest";
import { lastContacted, orderTimeline, pageOfTimeline, timelineKind, type TimelineItem } from "../src/timeline";

const item = (kind: TimelineItem["kind"], day: string, title: string, href = `/${title}`): TimelineItem => ({ kind, at: new Date(`${day}T12:00:00Z`), title, href });

describe("a timeline", () => {
  it("goes from newest to oldest, whatever the kind, with each thing once", () => {
    const all = [item("note", "2026-03-01", "b"), item("thread", "2026-03-03", "a"), item("event", "2026-04-01", "later"), item("task", "2026-03-01", "a2"), item("thread", "2026-02-01", "a")];
    expect(orderTimeline(all).map((i) => [i.title, i.at.toISOString().slice(0, 10)])).toEqual([["later", "2026-04-01"], ["a", "2026-03-03"], ["a2", "2026-03-01"], ["b", "2026-03-01"]]);
    expect(orderTimeline([...all].reverse())).toEqual(orderTimeline(all));
  });
  it("knows when there was last contact", () => {
    const now = new Date("2026-03-10T00:00:00Z");
    expect(lastContacted([item("event", "2026-03-20", "to come"), item("task", "2026-03-09", "t"), item("thread", "2026-03-02", "m"), item("event", "2026-03-05", "met")], now)).toEqual(new Date("2026-03-05T12:00:00Z"));
    expect(lastContacted([item("note", "2026-03-01", "n")], now)).toBeNull();
  });
  it("can show one kind, and counts them all", () => {
    const all = orderTimeline([item("note", "2026-03-01", "b"), item("thread", "2026-03-03", "a"), item("thread", "2026-03-02", "c")]);
    expect(pageOfTimeline(all, undefined, 2)).toMatchObject({ items: [{ title: "a" }, { title: "c" }], more: true, counts: { thread: 2, note: 1 } });
    expect(pageOfTimeline(all, "note", 2)).toMatchObject({ items: [{ title: "b" }], more: false, counts: { thread: 2 } });
    expect(["channel", "canvas", "response", "attachment", "other", "constructor"].map(timelineKind)).toEqual(["message", "note", "other", "file", "other", "other"]);
  });
});
