import type { Metadata } from "next";
import { ActionButton } from "@/components/forms";
import { team } from "@/lib/platform";
import { join } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Join a conversation" };

export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const it = await team().guests.invitation(token);
  return (
    <div className="dk-root">
      <main className="dk-main">
        {it ? (
          <>
            <h1>Join #{it.channel}</h1>
            <p>
              Hello {it.name}. You&apos;ve been invited to this conversation as a guest. You can read it and write in it, and everyone in it sees you as a guest.
            </p>
            <ActionButton action={join.bind(null, token)} className="dk-button">
              Join
            </ActionButton>
            <p className="dk-hint" style={{ marginTop: 16 }}>
              The link works once, in this browser. Joining keeps a cookie here so you stay in.
            </p>
          </>
        ) : (
          <>
            <h1>This link doesn&apos;t work any more</h1>
            <p>It&apos;s been used already, or its time is up. If you&apos;ve joined before, open the page you got then. Otherwise ask whoever sent it for a new one.</p>
          </>
        )}
      </main>
    </div>
  );
}
