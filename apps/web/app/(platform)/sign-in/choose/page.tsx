import { PASSWORD_MIN } from "@platform/auth";
import type { Metadata } from "next";
import { accounts, platformMail, workspace } from "@/lib/platform";
import { ChoosePassword } from "../links";

export const metadata: Metadata = { title: "Choose a password" };
export const dynamic = "force-dynamic";

/** Where a link in an invitation, or for a forgotten password, goes. */
export default async function ChoosePage({ searchParams }: { searchParams: Promise<{ t?: string | string[] }> }) {
  const { t } = await searchParams;
  const token = typeof t === "string" ? t : "";
  const who = accounts()?.invitee(token);
  if (!who)
    return (
      <>
        <h1>That link doesn&apos;t work any more</h1>
        <p>It has been used, or is too old. If you were invited, ask for another invitation.</p>
        <p>
          <a href="/sign-in">Sign in</a>
          {platformMail() && (
            <>
              {" "}
              or <a href="/sign-in/forgot">ask for a new link</a>
            </>
          )}
        </p>
      </>
    );
  return (
    <>
      <h1>{who.first ? `Welcome to ${workspace().name ?? "Docket"}, ${who.name}` : "Choose a new password"}</h1>
      <p className="note">
        You sign in as {who.email}. {!who.first && "Everywhere you're signed in now is signed out."}
      </p>
      <ChoosePassword token={token} email={who.email} min={PASSWORD_MIN} />
    </>
  );
}
