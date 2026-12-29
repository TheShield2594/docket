"use server";

import { meantFor, nextFree, readKey, type PlanOrder } from "@platform/team/day";
import { TeamError } from "@platform/team/server";
import { attempt, text } from "@/lib/actions";
import { addDays, dayLabel, dayOf, fromLocal, validZone } from "@/lib/dates";
import { team } from "@/lib/platform";
import { readQuickTask } from "@/lib/quick-task";
import { timeZone } from "@/lib/time";
import { isMyEvent } from "@/lib/today";

const todayHere = async () => dayOf(new Date(), await timeZone());
const read = (keys: string[]) => keys.flatMap((k) => readKey(String(k)) ?? []);
/** As many as can be planned at once. */
const AT_ONCE = 200;

/** Puts tasks and events on the plan for a day, or without one for today. `blockId` is the time a task had before it was taken off. */
export async function planFor(keys: string[], day?: string, evening?: boolean, blockId?: string) {
  return attempt(async (s) => {
    const [list, on] = [read(keys).map((p) => ({ ...p, evening, blockId })), day ?? (await todayHere())];
    for (let i = 0; i < list.length; i += AT_ONCE) await team().day.plan(s, list.slice(i, i + AT_ONCE), on);
  });
}
export async function takeOff(keys: string[]) {
  return attempt((s) => team().day.unplan(s, read(keys)));
}
/** `day` is the one the page showed, which may have ended since. */
export async function arrange(day: string, order: PlanOrder) {
  return attempt((s) => team().day.arrange(s, day, { day: order.day.slice(0, 500), evening: order.evening.slice(0, 500) }));
}
/** Keeps time for a task by moving the time it has, or adding a private event. */
export async function keepTime(taskId: string, starts: string, ends: string, tz: string) {
  return attempt((s) => team().day.block(s, taskId, { startsAt: new Date(starts), endsAt: new Date(ends) }, validZone(tz)));
}

/** Keeps the next free hour of today for a task, without dragging it there. */
export async function keepNext(taskId: string) {
  return attempt(async (s) => {
    const tz = await timeZone();
    const now = new Date();
    const today = dayOf(now, tz);
    const midnight = fromLocal(`${addDays(today, 1)}T00:00`, tz);
    const [events, plan] = await Promise.all([team().events.between(s, now, midnight), team().day.get(s, today)]);
    const own = [...plan.day, ...plan.evening].find((p) => p.id === taskId)?.block?.id;
    const times = nextFree(events.filter((e) => !e.allDay && e.id !== own && isMyEvent(e, s.user.id, today)), now, midnight);
    if (!times) throw new TeamError("invalid", "There's no free hour left today.");
    await team().day.block(s, taskId, times, tz);
  });
}

/** Adds a task for the person who typed it, planned for today unless it says it's due later. */
export async function capture(data: FormData): Promise<{ error?: string; said?: string }> {
  let said = "";
  const result = await attempt(async (s) => {
    const quick = await readQuickTask(s, text(data, "title"));
    const task = await team().tasks.create(s, { title: quick.title, dueOn: quick.dueOn, priority: quick.priority, projectId: quick.projectId, repeatRule: quick.repeatRule, assigneeId: s.user.id, isPrivate: data.get("private") === "on" });
    const on = meantFor(quick.dueOn, quick.today);
    if (on) await team().day.plan(s, [{ kind: "task", id: task.id }], on);
    else said = `Added “${quick.title}”, due ${dayLabel(quick.dueOn!)}. It isn't on today's plan.`;
  });
  return { ...result, ...(said && !result.error ? { said } : {}) };
}

export async function madePlan(day: string) {
  return attempt((s) => team().day.planned(s, day));
}
export async function endDay(day: string, data: FormData) {
  return attempt((s) => team().day.review(s, day, text(data, "note")));
}
