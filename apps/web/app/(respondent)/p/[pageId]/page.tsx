import { TeamError } from "@platform/team/server";
import type { Metadata } from "next";
import { cache } from "react";
import { Rich } from "@/components/rich";
import { team } from "@/lib/platform";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ pageId: string }> };

const read = cache(async (id: string) => {
  try {
    return await team().publishing.read(id);
  } catch (e) {
    if (e instanceof TeamError) return null;
    throw e;
  }
});
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await read((await params).pageId))?.title ?? "Not found" };
}

export default async function PublishedNote({ params }: Props) {
  const { pageId } = await params;
  const page = await read(pageId);
  return (
    <div className="dk-root pub">
      <main className="dk-main">
        <h1>{page ? page.title : "There's nothing here"}</h1>
        {page ? <Rich text={page.text} base={1} outside={{ files: `/api/p/${pageId}` }} /> : <p>This page doesn&apos;t exist, or it isn&apos;t shared any more.</p>}
      </main>
    </div>
  );
}
