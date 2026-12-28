import type { Session } from "@platform/auth";
import { ActionForm } from "@/components/forms";
import { GiveTo, People } from "@/components/seen-by";
import { team } from "@/lib/platform";
import { setEveryone } from "./actions";

const EVERYONE = { edit: "Everyone can see and change it", view: "Everyone can see it, some can change it", none: "Private, for people you choose" } as const;

/** Who can see a database and change it. Its rows, their pages and the files in them go by this. */
export async function Access({ session, id, everyone, mine, manage }: { session: Session; id: string; everyone: keyof typeof EVERYONE; mine: boolean; manage: boolean }) {
  const about = { kind: "database", id };
  const { owner, people } = await team().access.list(session, about);
  return (
    <section className="block" aria-labelledby="access-h">
      <h2 id="access-h">Who can use this</h2>
      {manage ? (
        <ActionForm action={setEveryone.bind(null, id)} auto key={everyone}>
          <select name="everyone" defaultValue={everyone} aria-label="What everyone can do">
            <option value="edit">{EVERYONE.edit}</option>
            <option value="view">{EVERYONE.view}</option>
            {mine && <option value="none">{EVERYONE.none}</option>}
          </select>
        </ActionForm>
      ) : (
        <p className="note">{everyone === "none" ? "It's private. These people can see it:" : `${EVERYONE[everyone]}.`}</p>
      )}
      {everyone !== "edit" && (
        <>
          <ul className="seen__list">
            <li>{mine ? "You" : owner}</li>
            {everyone === "view" && <li>Admins</li>}
            <People about={about} people={people} manage={manage} />
          </ul>
          {manage && <GiveTo session={session} about={about} people={people} />}
        </>
      )}
    </section>
  );
}
