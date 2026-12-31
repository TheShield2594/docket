"use server";

import { spam } from "@platform/docket/server";
import { after } from "next/server";
import { sendReset, tellOldAddress } from "@/lib/account-mail";
import { text, type Result } from "@/lib/actions";
import { messageOf } from "@/lib/guard";
import { accounts, mustHaveAccounts, platformMail, spamGuard, visitorIp } from "@/lib/platform";
import { goOn, userAgent } from "./enter";

/** Says the same whether or not anyone has the address, and takes as long. */
export async function forgot(data: FormData): Promise<Result> {
  const email = text(data, "email").trim().toLowerCase().slice(0, 254);
  const hit = async (what: string, who: string, limit: number) => (await spamGuard.forgotten.hit(spam.visitorKey(spamGuard.secret(), what, who), limit)).allowed;
  if (!platformMail()) return { error: "This server can't send mail. Ask an admin for a new password." };
  if (!(await hit("forgot from", await visitorIp(), 20))) return { error: "Too many tries. Wait an hour, or ask an admin for a new password." };
  // Nobody's mailbox can be filled this way, and saying so would tell that they're here.
  if (!(await hit("forgot", email, 3))) return;
  const found = accounts()?.forgot(email);
  if (found) after(() => sendReset(found.email, found.token));
}

export async function choosePassword(token: string, data: FormData): Promise<Result> {
  if (text(data, "next") !== text(data, "again")) return { error: "The two passwords aren't the same." };
  let done;
  try {
    done = await mustHaveAccounts().choosePassword(token, text(data, "next"), await userAgent());
  } catch (e) {
    return { error: messageOf(e) };
  }
  await goOn(done);
}

export async function confirmEmail(token: string): Promise<Result> {
  const a = mustHaveAccounts();
  const change = a.newEmail(token);
  try {
    a.confirmEmail(token);
  } catch (e) {
    return { error: messageOf(e) };
  }
  if (change) after(() => tellOldAddress(change.from, change.to));
}
