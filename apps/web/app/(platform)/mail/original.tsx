"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * A message as its sender laid it out, or as text. The frame has no scripts, ours
 * included, so its height is read from here.
 */
export function Original({ id, from, rich, remote, children }: { id: string; from: string; rich: boolean; remote: boolean; children: ReactNode }) {
  const [laidOut, setLaidOut] = useState(rich);
  const [images, setImages] = useState(false);
  const [height, setHeight] = useState(200);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let inside: ResizeObserver | undefined;
    const measure = () => {
      const body = el.contentDocument?.body;
      // Closed messages have no size yet.
      if (body && el.offsetWidth) setHeight(Math.min(Math.max(body.scrollHeight, body.offsetHeight, 60) + 2, 20_000));
    };
    const loaded = () => {
      inside?.disconnect();
      const body = el.contentDocument?.body;
      if (!body) return;
      inside = new ResizeObserver(measure);
      inside.observe(body);
      measure();
    };
    const outside = new ResizeObserver(measure);
    outside.observe(el);
    el.addEventListener("load", loaded);
    // It may have loaded before this page's script did.
    loaded();
    return () => {
      el.removeEventListener("load", loaded);
      outside.disconnect();
      inside?.disconnect();
    };
  }, [laidOut, images]);

  return (
    <>
      <p className="mails__act">
        {laidOut && remote && !images && (
          <button type="button" className="quiet" onClick={() => setImages(true)} title="The sender can tell that you opened it">
            Load images
          </button>
        )}
        <button type="button" className="quiet" onClick={() => setLaidOut(!laidOut)}>
          {laidOut ? "Show as text" : "Show original layout"}
        </button>
      </p>
      {laidOut && remote && !images && <p className="note">Images from the web aren&apos;t loaded: they can tell the sender that you opened this.</p>}
      {laidOut ? (
        <iframe ref={frame} src={`/api/mail/messages/${id}${images ? "?images=1" : ""}`} title={`Message from ${from}`} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" loading="lazy" referrerPolicy="no-referrer" className="mails__frame" style={{ height }} />
      ) : (
        children
      )}
    </>
  );
}
