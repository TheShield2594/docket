/**
 * Live events over PostgreSQL LISTEN/NOTIFY, so they reach every app server.
 * One connection listens per process, however many pages are open.
 */
import type { Session } from "@platform/auth";
import type { DbHandle } from "@platform/db";
import type { LiveEvent } from "../model";

export const LIVE_CHANNEL = "team_live";

interface Wire extends LiveEvent {
  w: string;
  to?: string[];
  data?: string;
}
type Listener = (e: LiveEvent & { data?: string | undefined }) => void;

export interface LiveBus {
  /** Calls `listener` for events this person may see. Resolves once listening, and returns how to stop. */
  subscribe(s: Session, listener: Listener): Promise<() => void>;
  /** Calls `listener` when anything happens in one channel, without saying what. For its guests. */
  watchChannel(workspaceId: string, channelId: string, listener: () => void): Promise<() => void>;
  close(): Promise<void>;
}

export function createLiveBus({ pool }: Pick<DbHandle, "pool">): LiveBus {
  const listeners = new Map<Listener, Session>();
  const watchers = new Map<() => void, string>();
  let client: Promise<{ release(destroy?: boolean): void }> | null = null;
  let closed = false;

  function deliver(payload: string | undefined) {
    let e: Wire;
    try {
      e = JSON.parse(payload ?? "") as Wire;
    } catch {
      return;
    }
    for (const [fn, s] of listeners) {
      if (s.workspaceId === e.w && (!e.to || e.to.includes(s.user.id))) fn({ topic: e.topic, id: e.id, data: e.data });
    }
    // What comes with data, such as someone typing, leaves the page as it was.
    if (e.topic === "chat" && e.data === undefined) for (const [fn, where] of watchers) if (where === `${e.w} ${e.id}`) fn();
  }

  function listen() {
    client ??= (async () => {
      const c = await pool.connect();
      c.on("notification", (m) => deliver(m.payload));
      c.on("error", () => {
        client = null;
        c.release(true);
        const retry = () => {
          if (!closed && (listeners.size || watchers.size)) listen().catch(() => setTimeout(retry, 2000).unref());
        };
        setTimeout(retry, 500).unref();
      });
      await c.query(`LISTEN ${LIVE_CHANNEL}`);
      return c;
    })().catch((e: unknown) => {
      client = null;
      throw e;
    });
    return client;
  }

  return {
    async subscribe(s, listener) {
      listeners.set(listener, s);
      try {
        await listen();
      } catch (e) {
        listeners.delete(listener);
        throw e;
      }
      return () => void listeners.delete(listener);
    },
    async watchChannel(workspaceId, channelId, listener) {
      const fn = () => listener();
      watchers.set(fn, `${workspaceId} ${channelId}`);
      try {
        await listen();
      } catch (e) {
        watchers.delete(fn);
        throw e;
      }
      return () => void watchers.delete(fn);
    },
    async close() {
      closed = true;
      watchers.clear();
      listeners.clear();
      (await client?.catch(() => null))?.release(true);
      client = null;
    },
  };
}
