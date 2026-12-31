import type { Metadata } from "next";
import { spam } from "@platform/docket/server";
import { TeamError, type PublicBooking } from "@platform/team/server";
import { spamGuard, team, visitorIp } from "@/lib/platform";
import { cancelBooking, changeTimes, moveBooking } from "./actions";
import { Change } from "./change";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your booking" };

/** Null for a link that was never one. Guessing at them is held back like everything else here. */
async function load(token: string): Promise<PublicBooking | null> {
  if (!(await spamGuard.bookings.hit(spam.visitorKey(spamGuard.secret(), "book open", await visitorIp()), 100)).allowed) return null;
  return team()
    .bookings.guestBooking(token)
    .catch((e: unknown) => {
      if (e instanceof TeamError) return null;
      throw e;
    });
}

export default async function ChangePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const b = await load(token);
  return (
    <div className="dk-root">
      <main className="dk-main">
        {b ? (
          <>
            <h1>{b.title}</h1>
            {b.with.length > 0 && <p className="dk-hint">With {new Intl.ListFormat("en-GB").format(b.with)}</p>}
            {b.location && <p className="dk-hint">Where: {b.location}</p>}
            <Change key={`${b.startsAt.toISOString()} ${b.state}`} startsAt={b.startsAt.toISOString()} endsAt={b.endsAt.toISOString()} tz={b.tz} state={b.state} lastDay={b.move?.lastDay ?? null} load={changeTimes.bind(null, token)} move={moveBooking.bind(null, token)} cancel={cancelBooking.bind(null, token)} />
          </>
        ) : (
          <>
            <h1>There&apos;s no booking here</h1>
            <p>Check that you have the whole address from your invitation. If it still doesn&apos;t work, answer that mail instead.</p>
          </>
        )}
      </main>
    </div>
  );
}
