import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/forms";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, blocks } from "@/lib/platform";
import { deleteBlock, renameBlock } from "../actions";
import { BlockHost } from "./block-host";
import "@platform/docket/ui/builder.css";
import "@platform/docket/ui/renderer.css";

export const metadata: Metadata = { title: "Block" };
export const dynamic = "force-dynamic";

export default async function BlockPage({ params }: { params: Promise<{ blockId: string }> }) {
  const session = await requireSession();
  const { blockId } = await params;
  const block = await orNotFound(blocks().get(session, blockId));
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  return (
    <div className="wide">
      <p className="note">
        <Link href="/docket">Forms</Link> / <Link href="/docket/blocks">Blocks</Link> /
      </p>
      <h1>{block.name}</h1>
      {!canEdit ? (
        <p className="note">Changing blocks needs the editor role.</p>
      ) : (
        <>
          <ActionForm action={renameBlock.bind(null, blockId)} className="tools">
            <span className="inline">
              <label htmlFor="name">Name</label>
              <input id="name" name="name" required maxLength={100} defaultValue={block.name} autoComplete="off" />
            </span>
            <span className="inline">
              <label htmlFor="description">What it&apos;s for</label>
              <input id="description" name="description" maxLength={500} defaultValue={block.description} autoComplete="off" />
            </span>
            <button type="submit">Rename</button>
          </ActionForm>
          <BlockHost id={blockId} name={block.name} section={block.section} updatedAt={block.updatedAt.toISOString()} />
          <form action={deleteBlock.bind(null, blockId)}>
            <p>
              <button type="submit">Delete this block</button> <span className="note">Forms it was put in keep their copies.</span>
            </p>
          </form>
        </>
      )}
    </div>
  );
}
