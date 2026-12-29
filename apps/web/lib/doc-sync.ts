/**
 * Keeps one Yjs document in step with the server. Local edits are gathered for
 * a moment, then sent; edits from others arrive as a nudge over the live
 * connection, and are fetched. If the network drops, typing carries on and
 * everything is sent once it's back. Until then it's also kept in the browser,
 * so it's still there if the page is closed first.
 */
import type { LiveDetail } from "@/components/shell";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import * as Y from "yjs";
import { browserStore, type UnsentStore } from "./unsent";

export type SyncState = "saved" | "saving" | "offline" | "refused";
export const STATE: Record<SyncState, string> = { saved: "Saved", saving: "Saving…", offline: "Offline. Your changes are kept here and will be sent.", refused: "Not saved" };

const REMOTE = "remote";
const headers = { "Content-Type": "application/octet-stream" };
let made = 0;
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The apps with documents people edit together: also the address of their API, and the topic of their live events. */
export type DocApp = "notes" | "canvas" | "rows";

const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export class DocSync {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  #seq: number;
  #queue: Uint8Array[] = [];
  /** What's on its way to the server now. */
  #going: Uint8Array[] = [];
  #sending = false;
  /** Whether everything unsent is kept in the browser. */
  #kept = false;
  #keeping = false;
  #key: string;
  #pulling = false;
  #again = false;
  #retry = 1000;
  #sendTimer: ReturnType<typeof setTimeout> | undefined;
  #presenceTimer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;
  #url: string;

  constructor(
    readonly app: DocApp,
    readonly id: string,
    start: { seq: number; update: string | null },
    readonly onState: (s: SyncState, message?: string) => void,
    /** Whose edits these are, or null for someone who can only read. */
    readonly user: string | null = null,
    readonly store: UnsentStore = browserStore,
  ) {
    this.#key = `${user}/${app}/${id}/${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    this.#url = `/api/${app}/${id}`;
    this.#seq = start.seq;
    if (start.update) Y.applyUpdate(this.doc, fromBase64(start.update), REMOTE);
    this.doc.on("update", this.#onEdit);
    this.awareness.on("update", this.#onPresence);
  }

  start() {
    this.#stopped = false;
    window.addEventListener("team-live", this.#onLive);
    window.addEventListener("team-live-open", this.#pull);
    window.addEventListener("online", this.#wake);
    window.addEventListener("pagehide", this.#flush);
    void this.#pull();
    void this.#takeUp();
  }

  stop() {
    this.#stopped = true;
    window.removeEventListener("team-live", this.#onLive);
    window.removeEventListener("team-live-open", this.#pull);
    window.removeEventListener("online", this.#wake);
    window.removeEventListener("pagehide", this.#flush);
    clearTimeout(this.#sendTimer);
    clearTimeout(this.#presenceTimer);
    // Leaving straight after typing: send what's left, and take our cursor off everyone's screen.
    this.#flush();
    if (this.awareness.getLocalState()) {
      removeAwarenessStates(this.awareness, [this.doc.clientID], "gone");
      void this.#sendPresence();
    }
  }

  get unsent(): boolean {
    return this.#queue.length > 0 || this.#sending;
  }
  /** Whether closing the page now would lose something. */
  get atRisk(): boolean {
    return this.unsent && !this.#kept;
  }

  /** Keeps what's unsent in the browser, or forgets it once it's all sent. */
  #keep = async () => {
    if (!this.user) return;
    this.#kept = false;
    // The round in progress notices that this has changed, and goes again.
    if (this.#keeping) return;
    this.#keeping = true;
    let left: Uint8Array[];
    do {
      left = [...this.#going, ...this.#queue];
      this.#kept = left.length > 0;
      if (!left.length) await this.store.drop(this.#key);
      else if (!(await this.store.put({ key: this.#key, user: this.user, app: this.app, id: this.id, stamp: `${Date.now()}.${made++}`, at: Date.now(), data: Y.mergeUpdates(left) }))) {
        this.#keeping = this.#kept = false;
        return;
      }
    } while (!same(left, [...this.#going, ...this.#queue]));
    this.#kept = left.length > 0;
    this.#keeping = false;
  };

  /** Carries on with what an earlier page here couldn't send. */
  #takeUp = async () => {
    if (!this.user) return;
    const left = (await this.store.of(this.user)).filter((e) => e.app === this.app && e.id === this.id && e.key !== this.#key);
    if (!left.length || this.#stopped) return;
    for (const e of left) {
      // Queued as it is, not as whatever it changes: it may build on edits we haven't fetched yet.
      this.#queue.push(e.data);
      Y.applyUpdate(this.doc, e.data, REMOTE);
    }
    this.onState("saving");
    await this.#keep();
    // Ours has them now, if it could be kept.
    if (this.#kept || !this.unsent) for (const e of left) await this.store.drop(e.key, e.stamp);
    this.#sendTimer ??= setTimeout(this.#send, 0);
  };

  /** Sends what's left without waiting, as the page is going. It stays queued in case it isn't after all: sending it twice does no harm. */
  #flush = () => {
    if (this.#queue.length)
      void fetch(this.#url, { method: "POST", headers, body: Y.mergeUpdates(this.#queue) as BodyInit, keepalive: true })
        .then((res) => {
          if (res.ok && this.#stopped && !this.#sending) void this.store.drop(this.#key);
        })
        .catch(() => {});
  };

  #onEdit = (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE) return;
    this.#queue.push(update);
    this.onState("saving");
    void this.#keep();
    this.#sendTimer ??= setTimeout(this.#send, 300);
  };

  #wake = () => {
    this.#retry = 1000;
    clearTimeout(this.#sendTimer);
    this.#sendTimer = undefined;
    void this.#send();
    void this.#pull();
  };

  #send = async () => {
    this.#sendTimer = undefined;
    if (this.#sending || !this.#queue.length || this.#stopped) return;
    this.#sending = true;
    const batch = this.#queue;
    this.#queue = [];
    this.#going = batch;
    let wait = 0;
    try {
      const res = await fetch(this.#url, { method: "POST", headers, body: Y.mergeUpdates(batch) as BodyInit });
      if (res.ok) {
        const { seq } = (await res.json()) as { seq: number };
        // Ours was the next one, so there's nothing in between to fetch.
        if (seq === this.#seq + 1) this.#seq = seq;
        else void this.#pull();
        this.#retry = 1000;
        this.#going = [];
        void this.#keep();
        if (!this.#queue.length) this.onState("saved");
      } else if (res.status >= 500 || res.status === 429) throw new Error(String(res.status));
      else {
        this.#queue = [...batch, ...this.#queue];
        this.#going = [];
        this.#sending = false;
        return this.onState("refused", await res.text());
      }
    } catch {
      // Sending an edit twice does no harm, so it's always safe to try again.
      this.#queue = [...batch, ...this.#queue];
      this.#going = [];
      this.onState("offline");
      wait = this.#retry;
      this.#retry = Math.min(30_000, this.#retry * 2);
    }
    this.#sending = false;
    if (this.#queue.length && !this.#stopped) this.#sendTimer ??= setTimeout(this.#send, wait || 300);
  };

  #pull = async () => {
    if (this.#stopped) return;
    if (this.#pulling) {
      this.#again = true;
      return;
    }
    this.#pulling = true;
    try {
      const res = await fetch(`${this.#url}?since=${this.#seq}`);
      if (res.status === 200) Y.applyUpdate(this.doc, new Uint8Array(await res.arrayBuffer()), REMOTE);
      if (res.ok) this.#seq = Math.max(this.#seq, Number(res.headers.get("X-Doc-Seq")));
      else if (res.status === 404 || res.status === 403) this.onState("refused", "You can't open this any more.");
    } catch {
      // The next live event or reconnection tries again.
    }
    this.#pulling = false;
    if (this.#again) {
      this.#again = false;
      void this.#pull();
    }
  };

  #onLive = (event: Event) => {
    const e = (event as CustomEvent<LiveDetail>).detail;
    if (e.topic !== this.app || (e.id && e.id !== this.id)) return;
    if (e.data === undefined) return void this.#pull();
    try {
      applyAwarenessUpdate(this.awareness, fromBase64(e.data), REMOTE);
    } catch {
      // Someone else's cursor isn't worth an error.
    }
  };

  #onPresence = (_: unknown, origin: unknown) => {
    if (origin !== REMOTE && origin !== "gone" && origin !== "timeout") this.#presenceTimer ??= setTimeout(this.#sendPresence, 200);
  };
  #sendPresence = async () => {
    this.#presenceTimer = undefined;
    await fetch(`${this.#url}?presence`, { method: "POST", headers, body: encodeAwarenessUpdate(this.awareness, [this.doc.clientID]) as BodyInit, keepalive: true }).catch(() => {});
  };
}
