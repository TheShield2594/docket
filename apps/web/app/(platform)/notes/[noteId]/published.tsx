import { ActionButton } from "@/components/forms";
import { publish } from "@/lib/share-actions";

/** Whether anyone on the web can read this note, and where. */
export function Published({ noteId, page, canChange }: { noteId: string; page: { id: string; by: string } | null; canChange: boolean }) {
  if (!page && !canChange) return null;
  return (
    <section className="block" aria-labelledby="web-h">
      <h2 id="web-h">On the web</h2>
      {page ? (
        <>
          <p className="note">
            Anyone with <a href={`/p/${page.id}`}>this address</a> can read it as it is now. Published by {page.by}.
          </p>
          {canChange && (
            <ActionButton action={publish.bind(null, noteId, false)} className="quiet">
              Stop publishing
            </ActionButton>
          )}
        </>
      ) : (
        <ActionButton action={publish.bind(null, noteId, true)} className="quiet" confirm="Publish this note? Anyone with its address can read it, with its images and the names of people mentioned, and what's added to it later.">
          Publish to the web
        </ActionButton>
      )}
    </section>
  );
}
