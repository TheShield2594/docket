import "server-only";
import { esc, link, MailError, page } from "@platform/mail";
import { platformMail, workspace } from "./platform";

/** A short message with one link. Resolves to false if it couldn't be sent, which is also in the server's log. */
async function send(to: string, subject: string, lines: string[], open?: { path: string; words: string }): Promise<boolean> {
  const mail = platformMail();
  const base = process.env.APP_URL;
  if (!mail || !base) return false;
  const url = open && new URL(open.path, base).toString();
  try {
    await mail.send({
      to,
      subject,
      text: [lines[0], ...(open ? [`${open.words}: ${url}`] : []), ...lines.slice(1)].join("\n\n"),
      html: page(`<p>${esc(lines[0]!)}</p>${open ? `<p>${link(url!, open.words)}</p>` : ""}${lines.slice(1).map((l) => `<p>${esc(l)}</p>`).join("")}`),
    });
    return true;
  } catch (e) {
    if (!(e instanceof MailError)) throw e;
    console.error("Mail about an account wasn't sent:", e.message);
    return false;
  }
}
const oneLine = (s: string) => s.replace(/\s+/g, " ");
const here = () => oneLine(workspace().name ?? "Docket");
const choose = (token: string) => `/sign-in/choose?t=${encodeURIComponent(token)}`;

export const sendInvitation = (to: string, token: string, by: string) =>
  send(to, `${oneLine(by)} has invited you to ${here()}`, [`${by} has added you to ${here()}. Choose a password to get in.`, "The link works once, for a week. If you weren't expecting this, you can ignore it."], { path: choose(token), words: "Choose your password" });
export const sendReset = (to: string, token: string) =>
  send(to, `Choose a new password for ${here()}`, ["Someone asked for a new password for this address.", "The link works once, for an hour. If that wasn't you, you can ignore this: your password hasn't changed."], { path: choose(token), words: "Choose a new password" });
export const sendProof = (to: string, token: string) =>
  send(to, `Confirm your address for ${here()}`, [`Confirm that you want to sign in to ${here()} with this address.`, "The link works for a day. If you didn't ask for this, you can ignore it."], { path: `/sign-in/address?t=${encodeURIComponent(token)}`, words: "Confirm this address" });
export const tellOldAddress = (from: string, to: string) => send(from, `Your address for ${here()} has changed`, [`You now sign in to ${here()} with ${to}, not this address.`, "If you didn't change it, tell an admin straight away."]);
