/**
 * Counting how far people get with a form, for whoever runs it. Only that
 * something happened is sent: never an answer, nor anything that says who it
 * was. What has been counted is remembered in this tab alone, so that a
 * reload isn't a second visit.
 */
import { domId } from "./dom";
import type { FormDefinition } from "../../schema/form";

/** What to count: an event, and the page, question or number of seconds it's about. */
export type VisitEvent = ["view"] | ["start"] | ["page", string] | ["leave", string] | ["back", string] | ["submit", number | null];

interface Remembered {
  pages: string[];
  startedAt?: number;
  /** The last question they touched. */
  last?: string;
  /** Counted as having left at this question. Taken back if they return. */
  left?: string;
  /** Saved to finish later, so leaving isn't giving up. */
  saved?: boolean;
}

interface Store {
  get(): string | null;
  set(value: string | null): void;
}

export class Visit {
  private seen: Remembered;
  constructor(
    private readonly send: (events: VisitEvent[]) => void,
    private readonly store: Store,
    private readonly now: () => number = Date.now,
  ) {
    try {
      this.seen = JSON.parse(store.get() ?? "") as Remembered;
      if (!Array.isArray(this.seen.pages)) throw new Error();
    } catch {
      this.seen = { pages: [] };
    }
  }

  /** The form is on screen. With `resumed`, an earlier visit goes on, which got as far as these pages. */
  open(page: string, resumed?: string[]) {
    const events: VisitEvent[] = [];
    if (!this.seen.pages.length) {
      if (resumed) this.seen = { pages: [...new Set([...resumed, page])], saved: false };
      else {
        events.push(["view"], ["page", page]);
        this.seen.pages = [page];
      }
    }
    this.report([...this.back(), ...events]);
  }
  page(id: string) {
    if (this.seen.pages.includes(id)) return;
    this.seen.pages.push(id);
    this.report([["page", id]]);
  }
  touched(field: string) {
    this.seen.last = field;
    this.report([]);
  }
  answered() {
    // Not in a resumed visit, which started elsewhere.
    if (this.seen.startedAt || this.seen.saved !== undefined) return;
    this.seen.startedAt = this.now();
    this.report([["start"]]);
  }
  saved() {
    this.seen.saved = true;
    this.report([]);
  }
  leave() {
    if (!this.seen.last || this.seen.left || this.seen.saved) return;
    this.seen.left = this.seen.last;
    this.report([["leave", this.seen.last]]);
  }
  /** Back from having left, by reloading or the browser's own back button. */
  returned() {
    this.report(this.back());
  }
  sent() {
    const { startedAt } = this.seen;
    // Saving for later makes the time between meaningless.
    this.send([["submit", startedAt && !this.seen.saved ? Math.round((this.now() - startedAt) / 1000) : null]]);
    this.seen = { pages: [] };
    this.store.set(null);
  }

  private back(): VisitEvent[] {
    const { left } = this.seen;
    delete this.seen.left;
    return left ? [["back", left]] : [];
  }
  private report(events: VisitEvent[]) {
    this.store.set(JSON.stringify(this.seen));
    if (events.length) this.send(events);
  }
}

/** A visit that reports to an address, or null in a browser that asks not to be counted. */
export function visitTo(url: string, version: number): Visit | null {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (nav.globalPrivacyControl || nav.doNotTrack === "1") return null;
  const key = `docket visit ${url}`;
  return new Visit(
    (events) => {
      const body = JSON.stringify({ version, events });
      // Goes even as the page closes. Whether it gets there makes no difference to the form.
      if (!navigator.sendBeacon?.(url, new Blob([body], { type: "application/json" }))) void fetch(url, { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(() => {});
    },
    {
      // Refused in some embedded pages. Then a reload counts twice.
      get: () => {
        try {
          return sessionStorage.getItem(key);
        } catch {
          return null;
        }
      },
      set: (v) => {
        try {
          if (v === null) sessionStorage.removeItem(key);
          else sessionStorage.setItem(key, v);
        } catch {
          // As above.
        }
      },
    },
  );
}

/** The question an element belongs to, from the IDs its control and its options have. */
export function questionAt(el: Element | null, definition: FormDefinition): string | null {
  const fields = definition.pages.flatMap((p) => p.sections.flatMap((s) => s.fields));
  for (let e = el; e; e = e.parentElement) {
    if (!e.id.startsWith("dk-")) continue;
    for (const f of fields) {
      const id = domId(f.id);
      if (e.id !== id && !e.id.startsWith(`${id}-`)) continue;
      const rest = f.type === "group" ? /^-\d+-(.+)$/.exec(e.id.slice(id.length))?.[1] : undefined;
      return (f.type === "group" && f.fields.find((c) => rest === c.id || rest?.startsWith(`${c.id}-`))?.id) || f.id;
    }
  }
  return null;
}
