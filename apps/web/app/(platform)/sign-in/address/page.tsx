import type { Metadata } from "next";
import { accounts } from "@/lib/platform";
import { ConfirmEmail } from "../links";

export const metadata: Metadata = { title: "Confirm your address" };
export const dynamic = "force-dynamic";

/** Where the link sent to someone's new address goes. */
export default async function AddressPage({ searchParams }: { searchParams: Promise<{ t?: string | string[] }> }) {
  const { t } = await searchParams;
  const token = typeof t === "string" ? t : "";
  const change = accounts()?.newEmail(token);
  if (!change)
    return (
      <>
        <h1>That link doesn&apos;t work any more</h1>
        <p>
          It has been used, or is too old. Change your address in <a href="/settings">your settings</a> again.
        </p>
      </>
    );
  return (
    <>
      <h1>Confirm your address</h1>
      <p>
        Sign in with {change.to} from now on, instead of {change.from}?
      </p>
      <ConfirmEmail token={token} to={change.to} />
    </>
  );
}
