import type { Metadata } from "next";
import { platformMail } from "@/lib/platform";
import { Forgot } from "../links";

export const metadata: Metadata = { title: "Forgotten password" };
export const dynamic = "force-dynamic";

export default function ForgotPage() {
  return (
    <>
      <h1>Forgotten password</h1>
      {platformMail() ? <Forgot /> : <p>Ask an admin to make you a new one, under Settings, People.</p>}
      <p className="sign-in__again">
        <a href="/sign-in">Back to signing in</a>
      </p>
    </>
  );
}
