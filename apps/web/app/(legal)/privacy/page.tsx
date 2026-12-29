import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy policy" };

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy policy</h1>
      <p className="updated">Last updated: December 29, 2026</p>

      <h2>About Docket</h2>
      <p>Docket is a self-hosted app run by Brandon Shields for personal use.</p>

      <h2>Google data</h2>
      <p>
        When someone connects Google, Docket uses Gmail (scope <code>https://mail.google.com/</code>) and Google Calendar (scopes{" "}
        <code>https://www.googleapis.com/auth/calendar.events</code> and{" "}
        <code>https://www.googleapis.com/auth/calendar.calendarlist.readonly</code>) only to show, sync, and send that person&apos;s own mail and
        events inside Docket, and to answer questions through the optional assistant described below.
      </p>
      <p>OAuth tokens are encrypted with the server&apos;s MAIL_SECRET; synced mail and events are stored only in this server&apos;s database.</p>
      <p>Nothing is sold or used for ads or AI training.</p>
      <p>
        Docket does not share user data with third parties, except through its optional assistant, which is off by default. If an administrator enables
        the assistant, Docket may send content relevant to a user&apos;s question, including mail and calendar events, to the configured AI provider to
        answer that question. An administrator can exclude mail and private data from the assistant; both are excluded by default.
      </p>

      <h2>Disconnecting and revoking access</h2>
      <p>
        Disconnecting a mailbox or calendar deletes its tokens. Access can also be revoked from the Google Account&apos;s third-party connections
        page at <a href="https://myaccount.google.com/connections">https://myaccount.google.com/connections</a>.
      </p>

      <h2>Google API Services User Data Policy</h2>
      <p>
        Docket&apos;s use and transfer of information received from Google APIs adheres to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited
        Use requirements.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about privacy can be sent to <a href="mailto:bshields2594@gmail.com">bshields2594@gmail.com</a>.
      </p>
    </>
  );
}
