import { SEND_LATER } from "@platform/team/mail-schedule";
import Link from "@/components/link";

/** Times to choose from, for a form whose action reads `preset` and `at`. */
export function When({ label, button }: { label: string; button: string }) {
  return (
    <>
      <span>{label}</span>
      {SEND_LATER.map((x) => (
        <button key={x.id} name="preset" value={x.id} className="quiet">
          {x.label}
        </button>
      ))}
      <input type="datetime-local" name="at" aria-label={`${label} at`} />
      <button name="preset" value="custom">
        {button}
      </button>
    </>
  );
}

/** Beside the button that sends a message now. */
export function SendLater({ waiting }: { waiting: number }) {
  return (
    <>
      <details className="pop">
        <summary>Later</summary>
        <div className="pop__body">
          <When label="Send this" button="Schedule" />
        </div>
      </details>
      {waiting > 0 && (
        <p className="note send__waiting">
          <Link href="/chat/scheduled">
            {waiting} {waiting === 1 ? "message" : "messages"} scheduled here
          </Link>
        </p>
      )}
    </>
  );
}
