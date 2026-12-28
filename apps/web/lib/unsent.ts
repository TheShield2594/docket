/**
 * Edits that haven't reached the server yet, kept in this browser (IndexedDB)
 * so that closing the page, or the browser crashing, while offline loses
 * nothing. Only what's unsent is kept, only until it's sent, and it's only ever
 * sent as the person who wrote it.
 */
import { TRASH_DAYS } from "@platform/team/model";
import type { DocApp } from "./doc-sync";

export interface Unsent {
  key: string;
  user: string;
  app: DocApp;
  id: string;
  /** Changes each time it's saved, so nothing newer is dropped by mistake. */
  stamp: string;
  at: number;
  data: Uint8Array;
}
export interface UnsentStore {
  /** False if it couldn't be kept, as in some private windows. */
  put(entry: Unsent): Promise<boolean>;
  /** Everything of one person's. */
  of(user: string): Promise<Unsent[]>;
  /** Forgets an entry, unless it has changed since `stamp`. */
  drop(key: string, stamp?: string): Promise<void>;
}

/** What the server still refuses after this long belongs to something that's gone, or can't be opened any more. Longer than a note can be in the trash and still come back. */
const KEEP_MS = 2 * TRASH_DAYS * 86_400_000;

let opening: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  return (opening ??= new Promise<IDBDatabase>((done, fail) => {
    const r = indexedDB.open("platform-unsent", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("edits", { keyPath: "key" }).createIndex("user", "user");
    r.onsuccess = () => {
      // Let another tab change the format, or the person clear it.
      r.result.onversionchange = () => {
        r.result.close();
        opening = undefined;
      };
      r.result.onclose = () => (opening = undefined);
      done(r.result);
    };
    r.onerror = () => fail(r.error as Error);
  }).catch((e: unknown) => {
    opening = undefined;
    throw e;
  }));
}
async function within<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const tx = (await open()).transaction("edits", mode);
  return new Promise((done, fail) => {
    const r = run(tx.objectStore("edits"));
    tx.oncomplete = () => done(r.result);
    tx.onerror = tx.onabort = () => fail(tx.error as Error);
  });
}

export const browserStore: UnsentStore = {
  put: (entry) => within("readwrite", (s) => s.put(entry)).then(() => true, () => false),
  of: (user) => within<Unsent[]>("readonly", (s) => s.index("user").getAll(user)).catch(() => []),
  async drop(key, stamp) {
    await within("readwrite", (s) => {
      const r = s.get(key) as IDBRequest<Unsent | undefined>;
      r.onsuccess = () => r.result && (stamp === undefined || r.result.stamp === stamp) && s.delete(key);
      return r;
    }).catch(() => {});
  },
};

/** Sends what earlier pages left behind, whatever it belongs to. Sending an edit twice does no harm. */
export async function sendLeftovers(user: string, store: UnsentStore = browserStore, now = Date.now()): Promise<void> {
  for (const e of await store.of(user)) {
    const res = await fetch(`/api/${e.app}/${e.id}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: e.data as BodyInit }).catch(() => null);
    // Still offline: they'll be sent once we're back.
    if (!res) return;
    if (res.ok || (res.status < 500 && now - e.at > KEEP_MS)) await store.drop(e.key, e.stamp);
  }
}
