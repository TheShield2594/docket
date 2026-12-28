/**
 * What happens by itself to mail that arrives. A rule says what mail it's for and
 * what to do with it. No server imports, so what a rule does can be tested without
 * a database, and is said in the same words everywhere.
 */
import { SNOOZES } from "./snooze";

export interface MailRuleWhen {
  /** A whole address, `@domain.org` for everyone there, or part of a name or address. Empty for anyone. */
  from: string;
  /** Part of the subject. Empty for any. */
  subject: string;
  /** Only in conversations that have this label already, or got it from a rule before this one. */
  labelId: string | null;
}
export interface MailRuleThen {
  archive: boolean;
  read: boolean;
  /** Puts this label on. */
  addLabelId: string | null;
  assigneeId: string | null;
  /** One of `SNOOZES`. */
  snooze: string | null;
  /** From a sender who's blocked: it goes to the trash, and nobody's told. */
  block: boolean;
}
export type MailRuleParts = MailRuleWhen & MailRuleThen;
export const NO_RULE: MailRuleParts = { from: "", subject: "", labelId: null, archive: false, read: false, addLabelId: null, assigneeId: null, snooze: null, block: false };

export interface Arrived {
  from: { name: string; address: string };
  subject: string;
}
const ADDRESS = /^[^\s@]+@[^\s@]+$/;

export function isFrom(from: Arrived["from"], wanted: string): boolean {
  const w = wanted.trim().toLowerCase();
  const address = from.address.toLowerCase();
  if (!w) return true;
  // A whole address is that one and no longer one that ends the same way.
  if (ADDRESS.test(w)) return address === w;
  if (/^@[^\s@]+$/.test(w)) return address.endsWith(w) || address.endsWith(`.${w.slice(1)}`);
  return address.includes(w) || from.name.toLowerCase().includes(w);
}

/** Whether mail in a conversation with `labels` is what a rule is for. Everything the rule names has to fit. */
export const fits = (when: MailRuleWhen, mail: Arrived, labels: ReadonlySet<string>): boolean =>
  !!(when.from.trim() || when.subject.trim() || when.labelId) && isFrom(mail.from, when.from) && mail.subject.toLowerCase().includes(when.subject.trim().toLowerCase()) && (!when.labelId || labels.has(when.labelId));

export interface Outcome {
  block: boolean;
  archive: boolean;
  read: boolean;
  labels: string[];
  assigneeId: string | null;
  snooze: { choice: string; tz: string } | null;
}

/** What rules, in order, do with one message. The last one that assigns or snoozes counts, and nothing comes after a block. */
export function outcomeOf(rules: readonly (MailRuleParts & { tz: string })[], mail: Arrived, has: Iterable<string> = []): Outcome {
  const out: Outcome = { block: false, archive: false, read: false, labels: [], assigneeId: null, snooze: null };
  const labels = new Set(has);
  for (const r of rules) {
    if (!fits(r, mail, labels)) continue;
    if (r.block) return { ...out, block: true, archive: false, read: true, labels: [], assigneeId: null, snooze: null };
    out.archive ||= r.archive;
    out.read ||= r.read;
    if (r.addLabelId) {
      if (!labels.has(r.addLabelId)) out.labels.push(r.addLabelId);
      labels.add(r.addLabelId);
    }
    out.assigneeId = r.assigneeId ?? out.assigneeId;
    if (r.snooze) out.snooze = { choice: r.snooze, tz: r.tz };
  }
  // Put off until later is out of the inbox already, and archived it would never come back.
  if (out.snooze) out.archive = false;
  return out;
}

/** Why a rule can't be kept, or null. */
export function ruleError(r: MailRuleParts): string | null {
  if (!r.from.trim() && !r.subject.trim() && !r.labelId) return "Say which mail it's for: who it's from, what's in the subject, or a label.";
  if (r.block) return r.from.trim() ? null : "Say who to block.";
  if (!r.archive && !r.read && !r.addLabelId && !r.assigneeId && !r.snooze) return "Choose what to do with the mail.";
  if (r.archive && r.snooze) return "Choose either to archive or to snooze.";
  if (r.snooze && !SNOOZES.some((s) => s.id === r.snooze)) return "Choose when snoozed mail comes back.";
  return null;
}

/** A rule in words. `label` and `person` give the name of one. */
export function ruleText(r: MailRuleParts, label: (id: string) => string, person: (id: string) => string): string {
  if (r.block) return `Mail from ${r.from} goes to the trash`;
  const when = [r.from && `from ${r.from}`, r.subject && `with “${r.subject}” in the subject`, r.labelId && `labelled ${label(r.labelId)}`].filter(Boolean).join(" and ");
  const then = [r.archive && "is archived", r.read && "is marked read", r.addLabelId && `gets the label ${label(r.addLabelId)}`, r.assigneeId && `is given to ${person(r.assigneeId)}`, r.snooze && `is snoozed: ${SNOOZES.find((s) => s.id === r.snooze)?.label.toLowerCase()}`].filter(Boolean);
  return `Mail ${when} ${then.length > 1 ? `${then.slice(0, -1).join(", ")} and ${then.at(-1)}` : then[0]}`;
}
