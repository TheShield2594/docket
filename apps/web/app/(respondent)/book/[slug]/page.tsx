import type { Metadata } from "next";
import { HONEYPOT_NAME, spam } from "@platform/docket/server";
import { TeamError, type PublicPage } from "@platform/team/server";
import { spamGuard, team } from "@/lib/platform";
import { book, openTimes } from "./actions";
import { Booking } from "./booking";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }> };

/** Null for a page that's closed or was never there: the two look the same. */
const load = async (slug: string): Promise<PublicPage | null> =>
  team()
    .bookings.publicPage(slug)
    .catch((e: unknown) => {
      if (e instanceof TeamError) return null;
      throw e;
    });

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await load((await params).slug))?.title ?? "Not taking bookings" };
}

export default async function BookingPage({ params }: Props) {
  const { slug } = await params;
  const page = await load(slug);
  return (
    <div className="dk-root">
      <main className="dk-main">
        {page ? (
          <>
            <h1>{page.title}</h1>
            {page.with.length > 0 && <p className="dk-hint">With {new Intl.ListFormat("en-GB").format(page.with)}</p>}
            {page.location && <p className="dk-hint">Where: {page.location}</p>}
            {page.intro && <p className="dk-intro" style={{ whiteSpace: "pre-line" }}>{page.intro}</p>}
            <Booking page={page} stamp={spam.issueStamp(spamGuard.secret(), `book ${slug}`)} trap={HONEYPOT_NAME} load={openTimes.bind(null, slug)} book={book.bind(null, slug)} />
          </>
        ) : (
          <>
            <h1>Not taking bookings</h1>
            <p>This page isn&apos;t taking bookings. Check the address, or ask whoever sent it to you.</p>
          </>
        )}
      </main>
      <footer className="dk-footer">
        <span>Your name and email address are only used for this booking, and are seen by the organisation you&apos;re booking with.</span>
      </footer>
    </div>
  );
}
