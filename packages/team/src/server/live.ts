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
  close(): Promise<void>;
}

export function createLiveBus({ pool }: Pick<DbHandle, "pool">): LiveBus {
  const listeners = new Map<Listener, Session>();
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
  }

  function listen() {
    client ??= (async () => {
      const c = await pool.connect();
      c.on("notification", (m) => deliver(m.payload));
      c.on("error", () => {
        client = null;
        c.release(true);
        const retry = () => {
          if (!closed && listeners.size) listen().catch(() => setTimeout(retry, 2000).unref());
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
    async close() {
      closed = true;
      listeners.clear();
      (await client?.catch(() => null))?.release(true);
      client = null;
    },
  };
}
