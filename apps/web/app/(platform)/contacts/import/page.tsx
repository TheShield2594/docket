import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "@/components/link";
import { requireSession } from "@/lib/guard";
import { auth } from "@/lib/platform";
import { ImportContacts } from "./import";

export const metadata: Metadata = { title: "Import contacts" };

export default async function ImportPage() {
  const session = await requireSession();
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role === "viewer") redirect("/contacts");
  return (
    <div className="page page--narrow">
      <p className="crumb">
        <Link href="/contacts" data-hotkey="u">
          Contacts
        </Link>
      </p>
      <h1>Import contacts</h1>
      <p>Choose a CSV file, or a vCard file (.vcf) from an address book. You see what would happen before anything is added.</p>
      <p className="note">In a CSV file, the first row names the columns: Name, or First name and Last name, then any of Email, Phone, Company, Role, Stage, Website, Links, Tags, About, and your own fields by name.</p>
      <ImportContacts />
    </div>
  );
}
