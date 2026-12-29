import type { CrmKind } from "@platform/team/crm";
import { ActionButton, ActionForm } from "@/components/forms";
import { dayLabel, dayOf } from "@/lib/dates";
import { setFollowUp } from "./crm-actions";

/** The day to get in touch again. Whoever looks after them is told that morning. */
export function FollowUp({ kind, id, on, hasOwner, tz, canEdit }: { kind: CrmKind; id: string; on: string | null; hasOwner: boolean; tz: string; canEdit: boolean }) {
  const today = dayOf(new Date(), tz);
  if (!canEdit && !on) return null;
  return (
    <section className="block" aria-labelledby="follow-h">
      <h2 id="follow-h">Follow up</h2>
      {on && (
        <p className="inline">
          <strong className={on <= today ? "is-late" : undefined}>{on < today ? `Was due ${dayLabel(on)}` : dayLabel(on)}</strong>
          {canEdit && <ActionButton action={setFollowUp.bind(null, kind, id, undefined)}>{on <= today ? "Done" : "Clear"}</ActionButton>}
        </p>
      )}
      {canEdit && (
        <ActionForm action={setFollowUp.bind(null, kind, id)} className="fields" key={on}>
          <label>
            {on ? "Move to" : "On"}
            <input type="date" name="on" required min={today} defaultValue={on && on >= today ? on : undefined} />
          </label>
          <button>{on ? "Move" : "Set"}</button>
          <p className="note">{hasOwner ? "Whoever looks after them is told that morning." : "Nobody looks after them, so whoever sets it is told that morning."}</p>
        </ActionForm>
      )}
    </section>
  );
}
