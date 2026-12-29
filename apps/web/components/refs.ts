"use client";

import type { EntityRef, LiveTopic } from "@platform/team/model";
import { useEffect, useSyncExternalStore } from "react";
import type { LiveDetail } from "./shell";

/**
 * What the things on this page look like right now, to the person looking.
 * Text and drawings only hold a thing's kind and ID; its title and status come
 * from here, and are read again when something changes.
 */
export type Refs = ReadonlyMap<string, EntityRef | null>;

export const TOPIC: Record<string, LiveTopic> = { task: "tasks", note: "notes", canvas: "canvas", event: "events", contact: "contacts", company: "contacts", file: "files", folder: "files", row: "databases", database: "databases", view: "databases", thread: "mail", message: "chat", channel: "chat", pull: "pulls" };
const PER_REQUEST = 100;

let known: Refs = new Map();
const wanted = new Map<string, number>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

async function load() {
  timer = undefined;
  const keys = [...asked];
  asked.clear();
  for (let i = 0; i < keys.length; i += PER_REQUEST) {
    const some = keys.slice(i, i + PER_REQUEST);
    const res = await fetch(`/api/refs?${new URLSearchParams(some.map((k) => ["ref", k]))}`).catch(() => null);
    // The next change, or being back online, asks again.
    if (!res?.ok) continue;
    const found = (await res.json()) as Record<string, EntityRef>;
    known = new Map([...known, ...some.map((k) => [k, found[k] ?? null] as const)]);
    for (const l of listeners) l();
  }
}
function ask(keys: Iterable<string>, ms: number) {
  for (const k of keys) asked.add(k);
  if (asked.size) timer ??= setTimeout(() => void load(), ms);
}
const onLive = (event: Event) => {
  const { topic, data } = (event as CustomEvent<LiveDetail>).detail;
  if (data === undefined) ask([...wanted.keys()].filter((k) => TOPIC[k.slice(0, k.indexOf(":"))] === topic), 400);
};
const onOpen = () => ask(wanted.keys(), 0);

export function subscribeRefs(listener: () => void): () => void {
  if (!listeners.size) {
    window.addEventListener("team-live", onLive);
    window.addEventListener("team-live-open", onOpen);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.removeEventListener("team-live", onLive);
    window.removeEventListener("team-live-open", onOpen);
    known = new Map();
  };
}
export const currentRefs = (): Refs => known;

/** Keeps these up to date until the returned function is called. */
export function wantRefs(keys: string[]): () => void {
  for (const k of keys) wanted.set(k, (wanted.get(k) ?? 0) + 1);
  ask(keys.filter((k) => !known.has(k)), 0);
  return () => {
    for (const k of keys) {
      const n = wanted.get(k)! - 1;
      if (n) wanted.set(k, n);
      else wanted.delete(k);
    }
  };
}

const NONE: Refs = new Map();
/** `undefined` for one that's still loading, `null` for one that's gone or can't be seen. */
export function useRefs(keys: string[]): Refs {
  const all = useSyncExternalStore(subscribeRefs, currentRefs, () => NONE);
  const joined = [...new Set(keys)].sort().join(" ");
  useEffect(() => (joined ? wantRefs(joined.split(" ")) : undefined), [joined]);
  return all;
}
