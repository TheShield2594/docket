import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "@/components/link";
import { emailsOf } from "@platform/team/server";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { Write } from "../write";

export const metadata: Metadata = { title: "New mail" };

export default async function NewMail({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const [boxes, contacts, draft, snippets] = await Promise.all([orNotFound(team().mail.mailboxes(session)), team().contacts.list(session), p.draft ? team().mail.draft(session, { id: p.draft }) : null, team().mail.snippets(session)]);
  if (draft?.threadId) redirect(`/mail/${draft.threadId}`);
  return (
    <div className="page page--narrow">
      <p className="crumb">
        <Link href={p.draft ? "/mail?view=drafts" : "/mail"} data-hotkey="u">
          {p.draft ? "Drafts" : "Mail"}
        </Link>
      </p>
      <h1>{draft?.forwardOf ? "Forward" : "New mail"}</h1>
      {boxes.length === 0 ? (
        <div className="empty">
          <p>
            You need a mailbox to write from. <Link href="/mail/settings">Set one up</Link>.
          </p>
        </div>
      ) : p.draft && !draft ? (
        <div className="empty">
          <p>
            That draft has been sent or thrown away. <Link href="/mail/new">Write a new mail</Link>.
          </p>
        </div>
      ) : (
        <Write
          key={draft?.id ?? "new"}
          boxes={boxes.map((b) => ({ id: b.id, label: `${b.name} (${b.address})`, signature: b.signature }))}
          mailboxId={boxes.find((b) => b.id === p.box)?.id ?? boxes[0]!.id}
          contacts={contacts.flatMap((c) => emailsOf(c).map((email) => ({ id: c.id, name: c.name, email })))}
          snippets={snippets}
          to={p.to}
          draft={draft ?? undefined}
        />
      )}
    </div>
  );
}
