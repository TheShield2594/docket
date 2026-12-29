import type { FormState, PreparedForm } from "../../engine/evaluate";
import { markRedacted, NO_ROWS, originNote, receiptSections, teamItems, type ReceiptItem } from "./receipt-text";
import { SignatureDrawing } from "./drawing";

export { answerText } from "./receipt-text";

/** The answers as sent: for the confirmation page's printable copy, and for the team with `team`, which adds what the respondent wasn't shown which answers they didn't type, and which were redacted. */
export function AnswerList({ prepared, state, team }: { prepared: PreparedForm; state: FormState; team?: { prefilled: readonly string[]; redacted?: readonly string[] } | undefined }) {
  const redacted = team?.redacted ?? [];
  const noted = (items: ReceiptItem[]) => (team ? markRedacted(items, redacted).map((i) => ("text" in i && !i.redacted ? { ...i, note: originNote(prepared, i.id, team.prefilled) } : i)) : items) as ReceiptItem[];
  const unseen = team ? noted(teamItems(prepared, state, redacted)) : [];
  return (
    <div className="dk-receipt">
      {receiptSections(prepared, state).map((s) => (
        <section key={s.id} className="dk-receipt__section">
          {s.title && <h3 className="dk-receipt__heading">{s.title}</h3>}
          <Items items={noted(s.items)} />
        </section>
      ))}
      {unseen.length > 0 && (
        <section className="dk-receipt__section">
          <h3 className="dk-receipt__heading">Not shown to the respondent</h3>
          <Items items={unseen} />
        </section>
      )}
    </div>
  );
}

function Items({ items }: { items: ReceiptItem[] }) {
  return (
    <dl className="dk-receipt__list">
      {items.map((i) => (
        <div key={i.id} className={"rows" in i ? "dk-receipt__item dk-receipt__item--group" : "dk-receipt__item"}>
          <dt>{i.label}</dt>
          <dd>
            {"text" in i ? (
              <>
                {i.redacted ? <em className="dk-receipt__redacted">{i.text}</em> : i.text}
                {i.note && <span className="dk-receipt__note">{i.note}</span>}
                {i.drawing && <SignatureDrawing path={i.drawing} />}
              </>
            ) : i.rows.length === 0 ? (
              NO_ROWS
            ) : (
              i.rows.map((row) => (
                    <div key={row.id} className="dk-receipt__row">
                      <p className="dk-receipt__row-name">{row.name}</p>
                      <Items items={row.items} />
                    </div>
                  ))
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
