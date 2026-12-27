import { kindLabel } from "@platform/team/model";
import { HAPPENED } from "@platform/team/notices";
import type { InboxItem } from "@platform/team/server";
import { ActionButton } from "@/components/forms";
import Link from "@/components/link";
import { brief, fullDate } from "@/lib/dates";
import { setDone } from "./actions";

/** Something waiting for a person, or with `done`, something they've dealt with. */
export function InboxRow({ n, tz, done = false }: { n: InboxItem; tz: string; done?: boolean }) {
  return (
    <li data-row className={n.readAt ? "row" : "row row--unread"}>
      <span className={n.readAt ? "dot" : "dot dot--new"}>{!n.readAt && <span className="sr-only">Unread</span>}</span>
      <Link href={n.about.href} className="row__main">
        <span className="row__line">
          {n.actorName ? `${n.actorName} ` : ""}
          {HAPPENED[n.type]} {n.type !== "dm" && <strong>{n.about.title}</strong>}
        </span>
        {n.excerpt && n.excerpt !== n.about.title && <span className="row__sub">{n.excerpt}</span>}
      </Link>
      <span className="kind">{kindLabel(n.about.kind)}</span>
      <time dateTime={n.createdAt.toISOString()} title={fullDate(n.createdAt, tz)}>
        {brief(n.createdAt, tz)}
      </time>
      <ActionButton action={setDone.bind(null, [n.id], !done)} hotkey="e" className="quiet" aria-label={`${done ? "Move back" : "Done"}: ${n.about.title}`}>
        {done ? "Move back" : "Done"}
      </ActionButton>
    </li>
  );
}
