"use client";

/** Opens a call with sound only, in a small window of its own, so work can go on in this one. Without windows of its own, a tab does. */
export function Huddle({ id, underWay }: { id: string; underWay: boolean }) {
  const href = `/call/${id}?audio=1`;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      className="button"
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        // Asked for by name without an address first: if it's open already, loading it again would end the call in it.
        const w = window.open("", `call-${id}`, "popup,width=400,height=660");
        if (!w) return;
        e.preventDefault();
        if (w.location.pathname !== `/call/${id}`) w.location.href = href;
        w.focus();
      }}
    >
      {underWay ? "Join with sound only" : "Huddle"}
      <span className="sr-only"> (opens in a small window)</span>
    </a>
  );
}
