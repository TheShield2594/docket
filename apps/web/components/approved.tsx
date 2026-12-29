import { hourClock } from "@/lib/time";
import { fullDate } from "@/lib/dates";

export type Approval = { by: string; at: Date; changed: boolean };

/** Says which changes the assistant drafted, and who approved them. */
export async function Approved({ list, tz }: { list: Approval[] | undefined; tz: string }) {
  const clock = await hourClock();
  if (!list?.length) return null;
  return (
    <ul className="approved">
      {list.map((a, i) => (
        <li key={i}>
          {a.changed ? "Changed" : "Drafted"} by the assistant, approved by {a.by} <time dateTime={a.at.toISOString()}>{fullDate(a.at, tz, clock)}</time>
        </li>
      ))}
    </ul>
  );
}
