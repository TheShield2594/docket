import type { Metadata } from "next";

export const metadata: Metadata = { title: "Terms of use" };

export default function TermsPage() {
  return (
    <>
      <h1>Terms of use</h1>
      <p className="updated">Last updated: December 29, 2026</p>

      <h2>The service</h2>
      <p>Docket is a personal, self-hosted app run by Brandon Shields. It is provided as-is, with no warranty.</p>

      <h2>Your responsibilities</h2>
      <p>
        Users are responsible for their own content and for following Google&apos;s terms when connecting Google accounts.
      </p>

      <h2>Access</h2>
      <p>The operator can end access at any time.</p>

      <h2>Privacy</h2>
      <p>
        See the <a href="/privacy">privacy policy</a> for how Docket handles data.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about these terms can be sent to <a href="mailto:bshields2594@gmail.com">bshields2594@gmail.com</a>.
      </p>
    </>
  );
}
