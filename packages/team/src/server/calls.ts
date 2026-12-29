/**
 * Calls, held in a channel, a direct message or an event: whoever can see that
 * can join its call, and nobody else. Sound and pictures go through a LiveKit
 * server the workspace runs itself, and nothing here records them.
 *
 * Someone who loses access mid-call is put out: straight away when they leave
 * the channel, and otherwise when the worker next looks.
 *
 * Whoever started a call runs it. What that allows is in `call-rules`, and it only ever
 * narrows who can join: seeing the channel or event is asked for first, whatever a host says.
 */
import type { Session } from "@platform/auth";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import { canActOn, entryOf, isHost, nextHost, type CallFacts, type CallState } from "../call-rules";
import type { EntityRef } from "../model";
import { mentionToken } from "../text/index";
import type { createChat } from "./chat";
import { TeamError, type Core, type Tx } from "./core";
import { callPeople, calls, channels, events, mutes, notifications, type CallRow } from "./db/schema";

/** The server that carries the sound and pictures. */
export interface CallServer {
  /** Where browsers connect. */
  url: string;
  /** Lets one person into one room, for the next couple of minutes. Connections already made carry on. */
  token(room: string, person: { id: string; name: string }): Promise<string>;
  /** Who's in it, by user ID. Empty if there's no such room. */
  people(room: string): Promise<string[]>;
  remove(room: string, userId: string): Promise<void>;
  /** Turns someone's microphone off. They can turn it on again themselves. */
  mute(room: string, userId: string): Promise<void>;
}

/** Joining works out at once, or means waiting for a host to let them in. */
export type CallJoin = { url: string; token: string } | { waiting: true };
/** A call as someone in it sees it. */
export interface CallView {
  lobby: boolean;
  locked: boolean;
  /** Whether this person is one of its hosts. */
  isHost: boolean;
  hosts: string[];
  /** For hosts: who's at the door, and who was turned away or taken out. */
  waiting: { id: string; name: string }[];
  out: { id: string; name: string }[];
  /** Who could be asked to come: they belong to the conversation, and aren't in the call. */
  others: { id: string; name: string }[];
}

/** A call is over once it's been empty this long. New ones get as long for the first person to arrive. */
const EMPTY_MS = 90_000;
/** Someone waiting asks again every few seconds. After this long without, they've gone. */
const WAITING_MS = 30_000;

export function livekit({ url, publicUrl, key, secret }: { url: string; publicUrl: string; key: string; secret: string }): CallServer {
  const api = new RoomServiceClient(url.replace(/^ws/, "http"), key, secret, { requestTimeout: 5 });
  const gone = (e: unknown) => {
    // Its way of saying there's no such room, or nobody by that name in it.
    if ((e as { code?: string }).code !== "not_found") throw e;
  };
  return {
    url: publicUrl,
    async token(room, { id, name }) {
      const t = new AccessToken(key, secret, { identity: id, name, ttl: "2m" });
      t.addGrant({ roomJoin: true, room, canSubscribe: true, canPublish: true, canPublishData: true, canPublishSources: [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] });
      return t.toJwt();
    },
    people: async (room) => ((await api.listParticipants(room).catch(gone)) ?? []).map((p) => p.identity),
    async mute(room, userId) {
      const p = await api.getParticipant(room, userId).catch(gone);
      for (const t of p?.tracks ?? []) if (t.source === TrackSource.MICROPHONE && !t.muted) await api.mutePublishedTrack(room, userId, t.sid, true).catch(gone);
    },
    // Any key they were given before now stops working too, so they can't come straight back in.
    remove: async (room, userId) => void (await api.removeParticipant(room, userId, { revokeTokenTs: BigInt(Math.floor(Date.now() / 1000)) }).catch(gone)),
  };
}

/** The server set up for this platform, or undefined if there isn't one and calls aren't offered. */
export function callServerFromEnv(env: Record<string, string | undefined>): CallServer | undefined {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = env;
  if (!url && !key && !secret) return undefined;
  if (!url || !key || !secret) throw new Error("Calls need LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET. See docs/calls.md.");
  return livekit({ url, publicUrl: env.LIVEKIT_PUBLIC_URL || url.replace(/^http/, "ws"), key, secret });
}

export function createCalls(core: Core, chat: ReturnType<typeof createChat>, server?: CallServer) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That call doesn't exist, or you can't join it.");
  const PLACES = ["channel", "event"];

  /** The channel or event a call is held in, if this person can see it. A call has the same ID. */
  async function placesOf(s: Session, ids: string[], tx: Tx = db): Promise<EntityRef[]> {
    return [...(await core.resolve(s, ids.flatMap((id) => PLACES.map((kind) => ({ kind, id }))), tx)).values()];
  }
  async function mustSee(s: Session, id: string): Promise<EntityRef> {
    const [place] = await placesOf(s, [id]);
    if (!place) throw notFound();
    return place;
  }
  const mustOffer = () => {
    if (!server) throw new TeamError("invalid", "Calls aren't set up here. An administrator can add a call server: see docs/calls.md.");
    return server;
  };

  core.register({
    kind: "call",
    resolve: async (tx, s, ids) => (server ? await placesOf(s, ids, tx) : []).map((p) => ({ kind: "call", id: p.id, title: `Call in ${p.title}`, isPrivate: p.isPrivate, href: `/call/${p.id}` })),
  });

  /** Tells the pages of a channel or event that its call has started or ended. */
  async function tell(tx: Tx, c: CallRow): Promise<void> {
    // No ID or list of people: those who can see it re-read it, and it means nothing to anyone else.
    await core.emit(tx, c, c.kind === "channel" ? "chat" : "events");
  }
  /** Its rules, with whoever made the event. */
  async function factsOf(tx: Tx, c: CallRow): Promise<CallFacts> {
    const [e] = c.kind === "event" ? await tx.select({ by: events.createdBy }).from(events).where(eq(events.id, c.id)) : [];
    return { ...c, ownerId: e?.by ?? null };
  }
  const stateOf = async (tx: Tx, id: string, userId: string): Promise<CallState | null> =>
    (await tx.select({ state: callPeople.state }).from(callPeople).where(and(eq(callPeople.callId, id), eq(callPeople.userId, userId))))[0]?.state ?? null;
  const setState = (tx: Tx, callId: string, userId: string, state: CallState) =>
    tx.insert(callPeople).values({ callId, userId, state, updatedAt: new Date() }).onConflictDoUpdate({ target: [callPeople.callId, callPeople.userId], set: { state, updatedAt: new Date() } });

  /** Everyone who belongs to where a call is held: a channel's members, not everyone who could open it, or an event's people. */
  async function belonging(tx: Tx, c: Pick<CallRow, "id" | "kind">): Promise<string[]> {
    if (c.kind === "channel") return chat.membersOf(tx, c.id);
    const [e] = await tx.select({ by: events.createdBy, attendees: events.attendees }).from(events).where(eq(events.id, c.id));
    return e ? [...new Set([e.by, ...e.attendees])] : [];
  }

  /** Puts a call in people's inboxes, and on the page they have open. Those who can't see it, or keep calls out, hear nothing. */
  async function ring(tx: Tx, s: Session, c: Pick<CallRow, "id" | "kind">, place: EntityRef, userIds: string[], excerpt: string): Promise<void> {
    const told: string[] = [];
    for (const id of userIds) if (await core.notify(tx, s, id, "call", { kind: "call", id: c.id }, excerpt)) told.push(id);
    if (!told.length) return;
    const muted = await tx.select({ id: mutes.userId }).from(mutes).where(and(eq(mutes.workspaceId, s.workspaceId), eq(mutes.kind, c.kind), eq(mutes.entityId, c.id), inArray(mutes.userId, told)));
    const now = told.filter((id) => !muted.some((m) => m.id === id));
    // A direct message is called by the other person's name, which is this one's for them.
    const [dm] = c.kind === "channel" ? await tx.select({ type: channels.type }).from(channels).where(eq(channels.id, c.id)) : [];
    if (now.length) await core.emit(tx, s, "calls", c.id, now, JSON.stringify({ by: s.user.name, where: dm?.type === "dm" ? null : place.title }));
  }

  /** Forgets a call that's over, with everything that said it was on. */
  async function end(tx: Tx, id: string): Promise<CallRow | undefined> {
    const [over] = await tx.delete(calls).where(and(eq(calls.id, id), lt(calls.seenAt, new Date(Date.now() - EMPTY_MS)))).returning();
    if (over) await core.hush(tx, over, "call", [id]);
    return over;
  }

  /** Puts out anyone who can't see where the call is held any more, or was removed, and ends it if it's empty. */
  async function check(c: CallRow): Promise<void> {
    const people = await mustOffer().people(c.id);
    const members = core.auth.listWorkspaceMembers(c.workspaceId);
    const known = await db.select().from(callPeople).where(eq(callPeople.callId, c.id)).orderBy(asc(callPeople.updatedAt));
    const staying: string[] = [];
    for (const id of people) {
      const user = members.find((m) => m.user.id === id)?.user;
      const out = known.some((k) => k.userId === id && (k.state === "removed" || k.state === "denied"));
      if (out || !user || !(await placesOf({ user, workspaceId: c.workspaceId }, [c.id])).length) await server!.remove(c.id, id);
      else staying.push(id);
    }
    if (people.length) {
      const facts = await factsOf(db, c);
      const next = nextHost(facts, known.map((k) => k.userId).filter((id) => staying.includes(id)));
      return void (await db.update(calls).set({ seenAt: new Date(), ...(next ? { hostId: next } : {}) }).where(eq(calls.id, c.id)));
    }
    await db.transaction(async (tx) => {
      const over = await end(tx, c.id);
      if (over) await tell(tx, over);
    });
  }

  /** Something only a host may do, with the call held until it's done. */
  async function asHost<T>(session: Session | null, id: string, run: (tx: Tx, s: Session, c: CallRow, facts: CallFacts) => Promise<T>): Promise<T> {
    const s = core.allow(session, "viewer");
    await mustSee(s, id);
    mustOffer();
    return db.transaction(async (tx) => {
      const [c] = await tx.select().from(calls).where(eq(calls.id, id)).for("update");
      if (!c) throw new TeamError("not_found", "That call is over.");
      const facts = await factsOf(tx, c);
      if (!isHost(facts, s.user.id)) throw new TeamError("invalid", "Only a host of the call can do that.");
      return run(tx, s, c, facts);
    });
  }
  const mustActOn = (facts: CallFacts, s: Session, userId: string) => {
    if (!canActOn(facts, s.user.id, userId)) throw new TeamError("invalid", "You can't do that to a host of the call.");
  };
  /** The call server's part of a change that's already been made here. The worker finishes removing people if this fails. */
  async function serverDoes(run: (x: CallServer) => Promise<void>): Promise<void> {
    try {
      await run(server!);
    } catch (e) {
      console.error("The call server didn't answer:", e);
      throw new TeamError("invalid", "The call server didn't answer. Try again in a moment.");
    }
  }

  const service = {
    /** False if there's no call server: nothing about calls is shown. */
    offered: server !== undefined,

    async get(session: Session | null, id: string): Promise<{ place: EntityRef; people: string[] }> {
      const s = core.allow(session, "viewer");
      const place = await mustSee(s, id);
      const people = await mustOffer().people(id).catch(() => []);
      return { place, people: people.map((p) => core.nameOf(s, p)!) };
    },

    /** Whether a call is under way there. */
    async underWay(session: Session | null, id: string): Promise<boolean> {
      const s = core.allow(session, "viewer");
      if (!server || !(await placesOf(s, [id])).length) return false;
      return (await db.select({ id: calls.id }).from(calls).where(eq(calls.id, id))).length > 0;
    },

    /**
     * Lets this person in, or tells them to wait and ask again. The first one in a channel starts the call, and a message there
     * says so. `lobby` is for whoever starts it: the others wait until they're let in.
     */
    async join(session: Session | null, id: string, { lobby = false }: { lobby?: boolean } = {}): Promise<CallJoin> {
      const s = core.allow(session, "viewer");
      const place = await mustSee(s, id);
      const { url } = mustOffer();
      let live: string[] = [];
      await serverDoes(async (x) => void (live = await x.people(id)));
      return db.transaction(async (tx) => {
        // One left over from a call that ended while the worker wasn't running.
        if (!live.length) await end(tx, id);
        const [started] = await tx.insert(calls).values({ id, workspaceId: s.workspaceId, kind: place.kind, startedBy: s.user.id, lobby }).onConflictDoNothing().returning();
        // Held, so nobody is removed between looking and letting them in.
        const [c] = await tx.select().from(calls).where(eq(calls.id, id)).for("update");
        if (!c) throw new TeamError("conflict", "That call has just ended. Try again.");
        const entry = entryOf(await factsOf(tx, c), s.user.id, await stateOf(tx, id, s.user.id));
        if (entry === "locked") throw new TeamError("invalid", "This call is locked. Ask someone in it to unlock it.");
        if (entry === "refused") throw new TeamError("invalid", "A host has to let you in to this call again.");
        await setState(tx, id, s.user.id, entry === "in" ? "admitted" : "waiting");
        if (entry === "wait") return { waiting: true };
        let token = "";
        await serverDoes(async (x) => void (token = await x.token(id, s.user)));
        // Being asked to join is dealt with.
        const asked = await tx.delete(notifications).where(and(eq(notifications.workspaceId, s.workspaceId), eq(notifications.userId, s.user.id), eq(notifications.kind, "call"), eq(notifications.entityId, id))).returning({ id: notifications.id });
        if (asked.length) await core.emit(tx, s, "inbox", undefined, [s.user.id]);
        if (started) {
          if (place.kind === "channel") {
            await chat.postIn(tx, s, id, `Started a call: ${mentionToken({ label: "Join", kind: "call", id })}`, undefined, true);
            await ring(tx, s, c, place, await belonging(tx, c), "Started a call");
          }
          await tell(tx, c);
        }
        return { url, token };
      });
    },

    /** How a call is run, for someone in it. Null once it's over. */
    async view(session: Session | null, id: string): Promise<CallView | null> {
      const s = core.allow(session, "viewer");
      await mustSee(s, id);
      const [c] = await db.select().from(calls).where(eq(calls.id, id));
      if (!c || !server) return null;
      const [facts, known, belongs, live] = await Promise.all([factsOf(db, c), db.select().from(callPeople).where(eq(callPeople.callId, id)).orderBy(asc(callPeople.updatedAt)), belonging(db, c), server.people(id).catch(() => [] as string[])]);
      const host = isHost(facts, s.user.id);
      const named = (ids: string[]) => core.members(s).filter((m) => ids.includes(m.user.id)).map((m) => ({ id: m.user.id, name: m.user.name }));
      const since = Date.now() - WAITING_MS;
      return {
        lobby: c.lobby,
        locked: c.locked,
        isHost: host,
        hosts: [...new Set([facts.startedBy, facts.hostId, facts.ownerId].filter((x) => x !== null))],
        waiting: host ? named(known.filter((k) => k.state === "waiting" && k.updatedAt.getTime() > since).map((k) => k.userId)) : [],
        out: host ? named(known.filter((k) => k.state === "denied" || k.state === "removed").map((k) => k.userId)) : [],
        others: named(belongs.filter((x) => x !== s.user.id && !live.includes(x))),
      };
    },

    /** Has people wait at the door, or keeps everyone new out. */
    async setRules(session: Session | null, id: string, rules: { lobby?: boolean; locked?: boolean }): Promise<void> {
      await asHost(session, id, async (tx) => {
        const set = { ...(rules.lobby === undefined ? {} : { lobby: rules.lobby }), ...(rules.locked === undefined ? {} : { locked: rules.locked }) };
        if (Object.keys(set).length) await tx.update(calls).set(set).where(eq(calls.id, id));
      });
    },

    /** Lets someone in who's waiting, or was turned away or removed before. Or doesn't. */
    async admit(session: Session | null, id: string, userId: string, yes: boolean): Promise<void> {
      await asHost(session, id, async (tx, s, _c, facts) => {
        mustActOn(facts, s, userId);
        const state = await stateOf(tx, id, userId);
        if (!state || (!yes && state !== "waiting")) throw new TeamError("not_found", "They aren't waiting any more.");
        await setState(tx, id, userId, yes ? "admitted" : "denied");
      });
    },

    /** Takes someone out. They stay out until a host lets them in again. */
    async remove(session: Session | null, id: string, userId: string): Promise<void> {
      await asHost(session, id, async (tx, s, _c, facts) => {
        mustActOn(facts, s, userId);
        core.mustBeMember(s, userId);
        await setState(tx, id, userId, "removed");
      });
      // Only now, so that no new key can be made for them in between.
      await serverDoes((x) => x.remove(id, userId));
    },

    async mute(session: Session | null, id: string, userId: string): Promise<void> {
      await asHost(session, id, async (_tx, s, _c, facts) => mustActOn(facts, s, userId));
      await serverDoes((x) => x.mute(id, userId));
    },

    /** Makes someone in the call a host too. Whoever was given it before isn't one any more. */
    async handTo(session: Session | null, id: string, userId: string): Promise<void> {
      await asHost(session, id, async (tx, s, _c, facts) => {
        mustActOn(facts, s, userId);
        if ((await stateOf(tx, id, userId)) !== "admitted") throw new TeamError("invalid", "They have to be in the call first.");
        await tx.update(calls).set({ hostId: userId }).where(eq(calls.id, id));
      });
    },

    /** Asks people to come. Only those who belong to the channel or event can be, and being asked opens no door that's closed to them, unless a host asks. */
    async invite(session: Session | null, id: string, userIds: string[]): Promise<void> {
      const s = core.allow(session, "viewer");
      const place = await mustSee(s, id);
      mustOffer();
      await db.transaction(async (tx) => {
        const [c] = await tx.select().from(calls).where(eq(calls.id, id)).for("update");
        if (!c) throw new TeamError("not_found", "That call is over.");
        const facts = await factsOf(tx, c);
        const host = isHost(facts, s.user.id);
        if (!host && (await stateOf(tx, id, s.user.id)) !== "admitted") throw new TeamError("invalid", "Join the call first.");
        const belongs = await belonging(tx, c);
        const asked = [...new Set(userIds)];
        if (asked.some((x) => !belongs.includes(x))) throw new TeamError("invalid", "Only people in the conversation or event can be asked to its call.");
        if (host) for (const x of asked) if (canActOn(facts, s.user.id, x)) await setState(tx, id, x, "admitted");
        await ring(tx, s, c, place, asked, "Asked you to join the call");
      });
    },

    /** Worker: keeps every call to the people who can see where it's held. */
    async sweep(): Promise<void> {
      if (!server) return;
      for (const c of await db.select().from(calls)) await check(c).catch((e: unknown) => console.error(`Couldn't check call ${c.id}:`, e));
    },
  };

  return {
    service,
    /** Run after someone leaves a channel: they leave its call too. */
    async left(id: string): Promise<void> {
      if (!server) return;
      const [c] = await db.select().from(calls).where(eq(calls.id, id));
      // The worker does it soon if this fails.
      if (c) await check(c).catch((e: unknown) => console.error(`Couldn't check call ${id}:`, e));
    },
  };
}
