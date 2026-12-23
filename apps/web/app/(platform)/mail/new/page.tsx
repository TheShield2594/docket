import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionForm } from "@/components/forms";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { compose } from "../actions";
import { Attach } from "../attach";

export const metadata: Metadata = { title: "New mail" };

export default async function NewMail({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const [boxes, contacts] = await Promise.all([orNotFound(team().mail.mailboxes(session)), team().contacts.list(session)]);
  return (
    <div className="page page--narrow">
      <h1>New mail</h1>
      {boxes.length === 0 ? (
        <div className="empty">
          <p>
            You need a mailbox to write from. <Link href="/mail/settings">Set one up</Link>.
          </p>
        </div>
      ) : (
        <ActionForm action={compose.bind(null, undefined)} className="fields">
          <label>
            From
            <select name="mailbox" defaultValue={p.box ?? boxes[0]!.id}>
              {boxes.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.address})
                </option>
              ))}
            </select>
          </label>
          <label>
            To
            <input name="to" required defaultValue={p.to} list="addresses" autoFocus={!p.to} autoComplete="off" placeholder="Separate several with commas" />
          </label>
          <datalist id="addresses">
            {contacts.filter((c) => c.email).map((c) => (
              <option key={c.id} value={c.email!}>
                {c.name}
              </option>
            ))}
          </datalist>
          <label>
            Cc
            <input name="cc" autoComplete="off" />
          </label>
          <label>
            Subject
            <input name="subject" maxLength={500} autoComplete="off" autoFocus={!!p.to} />
          </label>
          <label>
            Message
            <textarea name="text" rows={12} required />
          </label>
          <Attach />
          <button className="button--primary">Send</button>
        </ActionForm>
      )}
    </div>
  );
}
