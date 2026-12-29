import { hourClock } from "@/lib/time";
import { plainText } from "@platform/team/text";
import Link from "@/components/link";
import { ActionForm } from "@/components/forms";
import { brief, fullDate } from "@/lib/dates";
import type { team } from "@/lib/platform";

type Doc = Awaited<ReturnType<ReturnType<typeof team>["notes"]["list"]>>[number];

/** The front page of notes and of canvases: find one, start one, or open one. */
export async function Documents({ docs, title, one, base, me, tz, q, adding, canEdit, create, none }: { docs: Doc[]; title: string; one: string; base: string; me: string; tz: string; q: string | undefined; adding: string | undefined; canEdit: boolean; create: (data: FormData) => Promise<{ error?: string } | void>; none: string }) {
  const clock = await hourClock();
  return (
    <div className="page">
      <header className="bar">
        <h1>{title}</h1>
        <form action={base} role="search" className="push">
          <input type="search" name="q" defaultValue={q} placeholder={`Search ${title.toLowerCase()}`} aria-label={`Search ${title.toLowerCase()}`} />
        </form>
      </header>
      {canEdit && (
        <ActionForm action={create} className="quick" aria-label={`Start a ${one}`}>
          <input name="title" required maxLength={200} placeholder={`Start a ${one}…`} aria-label="Title" autoComplete="off" autoFocus={adding === "1"} key={adding} />
          <label className="check">
            <input type="checkbox" name="private" /> Only me
          </label>
          <button>Start</button>
        </ActionForm>
      )}
      {docs.length === 0 ? (
        <div className="empty">
          <p>{q ? `No ${title.toLowerCase()} match that.` : none}</p>
        </div>
      ) : (
        <ul className="rows">
          {docs.map((n) => (
            <li key={n.id} data-row className="row">
              <Link href={`${base}/${n.id}`} className="row__main">
                <span className="row__line">
                  <strong>{n.title}</strong>
                </span>
                <span className="row__sub">{plainText(n.start) || "Empty"}</span>
              </Link>
              {n.isPrivate && <span className="kind">{n.createdBy !== me ? "shared with you" : n.isShared ? "shared in chat" : "only you"}</span>}
              <span className="row__who">{n.updatedByName}</span>
              <time dateTime={n.updatedAt.toISOString()} title={fullDate(n.updatedAt, tz, clock)}>
                {brief(n.updatedAt, tz, clock)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
