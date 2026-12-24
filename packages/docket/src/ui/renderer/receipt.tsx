import type { FormState, PreparedForm } from "../../engine/evaluate";
import { NO_ROWS, receiptSections, type ReceiptItem } from "./receipt-text";

export { answerText } from "./receipt-text";

/** The answers as sent, for the confirmation page's printable copy. */
export function AnswerList({ prepared, state }: { prepared: PreparedForm; state: FormState }) {
  return (
    <div className="dk-receipt">
      {receiptSections(prepared, state).map((s) => (
        <section key={s.id} className="dk-receipt__section">
          {s.title && <h3 className="dk-receipt__heading">{s.title}</h3>}
          <Items items={s.items} />
        </section>
      ))}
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
            {"text" in i
              ? i.text
              : i.rows.length === 0
                ? NO_ROWS
                : i.rows.map((row) => (
                    <div key={row.id} className="dk-receipt__row">
                      <p className="dk-receipt__row-name">{row.name}</p>
                      <Items items={row.items} />
                    </div>
                  ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}
