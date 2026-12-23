/**
 * Calls, held in a channel, a direct message or an event: whoever can see that
 * can join its call, and nobody else. Sound and pictures go through a LiveKit
 * server the workspace runs itself, and nothing here records them.
 *
 * Someone who loses access mid-call is put out: straight away when they leave
 * the channel, and otherwise when the worker next looks.
 */
import type { Session } from "@platform/auth";
import { and, eq, lt } from "drizzle-orm";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import type { EntityRef } from "../model";
import { mentionToken } from "../text/index";
import type { createChat } from "./chat";
import { TeamError, type Core } from "./core";
import { calls, type CallRow } from "./db/schema";

/** The server that carries the sound and pictures. */
export interface CallServer {
  /** Where browsers connect. */
  url: string;
  /** Lets one person into one room, for the next couple of minutes. Connections already made carry on. */
  token(room: string, person: { id: string; name: string }): Promise<string>;
  /** Who's in it, by user ID. Empty if there's no such room. */
  people(room: string): Promise<string[]>;
  remove(room: string, userId: string): Promise<void>;
}

/** A call is over once it's been empty this long. New ones get as long for the first person to arrive. */
const EMPTY_MS = 90_000;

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
      t.addGrant({ roomJoin: true, room, canSubscribe: true, canPublish: true, canPublishData: false, canPublishSources: [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] });
      return t.toJwt();
    },
    people: async (room) => ((await api.listParticipants(room).catch(gone)) ?? []).map((p) => p.identity),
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
  async function placesOf(s: Session, ids: string[]): Promise<EntityRef[]> {
    return [...(await core.resolve(s, ids.flatMap((id) => PLACES.map((kind) => ({ kind, id }))))).values()];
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
    resolve: async (_tx, s, ids) => (server ? await placesOf(s, ids) : []).map((p) => ({ kind: "call", id: p.id, title: `Call in ${p.title}`, isPrivate: p.isPrivate, href: `/call/${p.id}` })),
  });

  /** Tells the pages of a channel or event that its call has started or ended. */
  async function tell(c: CallRow): Promise<void> {
    // No ID or list of people: those who can see it re-read it, and it means nothing to anyone else.
    await core.emit(db, c, c.kind === "channel" ? "chat" : "events");
  }

  /** Puts out anyone who can't see where the call is held any more, and ends it if it's empty. */
  async function check(c: CallRow): Promise<void> {
    const people = await mustOffer().people(c.id);
    const members = core.auth.listWorkspaceMembers(c.workspaceId);
    for (const id of people) {
      const user = members.find((m) => m.user.id === id)?.user;
      if (!user || !(await placesOf({ user, workspaceId: c.workspaceId }, [c.id])).length) await server!.remove(c.id, id);
    }
    if (people.length) return void (await db.update(calls).set({ seenAt: new Date() }).where(eq(calls.id, c.id)));
    const [over] = await db.delete(calls).where(and(eq(calls.id, c.id), lt(calls.seenAt, new Date(Date.now() - EMPTY_MS)))).returning();
    if (over) await tell(over);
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

    /** Lets this person in. The first one in a channel starts the call, and a message there says so. */
    async join(session: Session | null, id: string): Promise<{ url: string; token: string }> {
      const s = core.allow(session, "viewer");
      const place = await mustSee(s, id);
      const { url } = mustOffer();
      let token: string;
      let live: string[];
      try {
        live = await server!.people(id);
        token = await server!.token(id, s.user);
      } catch (e) {
        console.error("The call server didn't answer:", e);
        throw new TeamError("invalid", "The call server didn't answer. Try again in a moment.");
      }
      await db.transaction(async (tx) => {
        // One left over from a call that ended while the worker wasn't running.
        if (!live.length) await tx.delete(calls).where(and(eq(calls.id, id), lt(calls.seenAt, new Date(Date.now() - EMPTY_MS))));
        const [started] = await tx.insert(calls).values({ id, workspaceId: s.workspaceId, kind: place.kind, startedBy: s.user.id }).onConflictDoNothing().returning();
        if (!started) return;
        if (place.kind === "channel") await chat.postIn(tx, s, id, `Started a call: ${mentionToken({ label: "Join", kind: "call", id })}`);
        else await core.emit(tx, s, "events");
      });
      return { url, token };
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
