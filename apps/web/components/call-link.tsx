/** Opens a channel's or event's call in a tab of its own, so work can go on beside it. */
export function CallLink({ id, underWay, className = "" }: { id: string; underWay: boolean; className?: string }) {
  return (
    <a href={`/call/${id}`} target="_blank" rel="noopener" className={`button${underWay ? " button--live" : ""} ${className}`}>
      {underWay ? "Join the call" : "Call"}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
