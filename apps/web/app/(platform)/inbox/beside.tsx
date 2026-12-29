"use client";

import { kindLabel } from "@platform/team/model";
import { HAPPENED } from "@platform/team/notices";
import type { InboxItem } from "@platform/team/server";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { MentionInput } from "@/components/mention-input";
import type { LiveDetail } from "@/components/shell";
import { INBOX_ACT_LABEL, inboxActs } from "@/lib/inbox-triage";
import { post } from "../chat/actions";
import { commentOnNote } from "../notes/actions";
import { commentOnTask } from "../tasks/actions";
import { actOnInbox, previewInbox, setDone, setRead } from "./actions";
import { SnoozeChoice } from "./row";
import { undoable } from "./undoable";

/** Where an answer written here goes, or null when it has to be written on the thing's own page. */
function answers(n: InboxItem): ((data: FormData) => Promise<{ error?: string }>) | null {
  const { kind, id, href } = n.about;
  if (kind === "task") return commentOnTask.bind(null, id);
  if (kind === "note") return commentOnNote.bind(null, id);
  if (kind === "channel") return post.bind(null, id, undefined);
  if (kind === "message") {
    const url = new URL(href, location.origin);
    return post.bind(null, url.pathname.split("/")[2]!, url.searchParams.get("thread") ?? id);
  }
  return null;
}

/** The chosen notification's record, beside the list. */
export function Beside({ n, wanted, canEdit, done }: { n: InboxItem | undefined; /** Whether there's room to show it. */ wanted: boolean; canEdit: boolean; done: boolean }) {
  const [shown, setShown] = useState<{ id: string; node: ReactNode }>();
  const turn = useRef(0);
  const id = n?.id;
  const load = useCallback((which: string, wait: number) => {
    const mine = ++turn.current;
    // Going quickly down the list shouldn't ask for everything on the way.
    const t = setTimeout(() => {
      previewInbox(which).then(
        (node) => mine === turn.current && setShown({ id: which, node }),
        () => mine === turn.current && setShown({ id: which, node: <p className="form-error">Couldn&apos;t load this. Check your connection, or open it.</p> }),
      );
    }, wait);
    return () => clearTimeout(t);
  }, []);
  // Again when something new has happened to it.
  const news = n && `${n.createdAt.getTime()} ${n.about.status ?? ""} ${n.about.title}`;
  useEffect(() => (id && wanted ? load(id, 150) : undefined), [id, wanted, news, load]);
  const about = n && `${n.entityId} ${n.about.id} ${n.about.href}`;
  useEffect(() => {
    if (!id || !wanted || !about) return;
    let stop: (() => void) | undefined;
    const heard = (e: Event) => {
      const { id: what, data } = (e as CustomEvent<LiveDetail>).detail;
      // Someone typing or moving their cursor isn't news.
      if (what && data === undefined && about.includes(what)) stop = load(id, 250);
    };
    window.addEventListener("team-live", heard);
    return () => {
      window.removeEventListener("team-live", heard);
      stop?.();
    };
  }, [id, wanted, about, load]);

  if (!n) return <div className="inbox__beside" />;
  const acts = inboxActs(n, canEdit);
  const answer = wanted && acts.includes("reply") ? answers(n) : null;
  return (
    <section className="inbox__beside" aria-label="Preview">
      <header>
        <p className="note">
          {n.actorName ? `${n.actorName} ` : ""}
          {HAPPENED[n.type]} <span className="kind">{kindLabel(n.about.kind)}</span>
        </p>
        <h2>{n.about.title}</h2>
        <div className="inline">
          <Link href={n.about.href} className="button">
            Open
          </Link>
          {acts.includes("complete") && !done && (
            <ActionButton key={`c${n.id}`} action={undoable("Task finished", () => actOnInbox(n.id, "complete"))}>
              {INBOX_ACT_LABEL.complete}
            </ActionButton>
          )}
          {acts.includes("archive") && !done && (
            <ActionButton key={`a${n.id}`} action={undoable("Mail archived", () => actOnInbox(n.id, "archive"))}>
              {INBOX_ACT_LABEL.archive}
            </ActionButton>
          )}
          {acts.includes("reply") && !answer && (
            <Link href={`/mail/${n.about.id}?reply=1`} className="button">
              {INBOX_ACT_LABEL.reply}
            </Link>
          )}
          <ActionButton key={`r${n.id}`} className="quiet" action={undoable(n.readAt ? "Marked unread" : "Marked read", () => setRead([n.id], !n.readAt))}>
            {n.readAt ? "Mark unread" : "Mark read"}
          </ActionButton>
          {!done && <SnoozeChoice key={`s${n.id}`} n={n} />}
          <ActionButton key={`d${n.id}`} className="quiet" action={undoable(done ? "Moved back" : "Marked done", () => setDone([n.id], !done))}>
            {done ? "Move back" : "Done"}
          </ActionButton>
        </div>
      </header>
      <div className="inbox__body" aria-busy={shown?.id !== n.id}>
        {shown?.id === n.id ? shown.node : <p className="note">Loading…</p>}
      </div>
      {answer && (
        <ActionForm key={n.id} action={answer} reset className="talk__form" onDone={() => load(n.id, 0)}>
          <MentionInput name="body" label="Reply" placeholder="Reply. @ links people, tasks, notes, mail…" rows={2} required />
          <button type="submit">Reply</button>
        </ActionForm>
      )}
    </section>
  );
}
