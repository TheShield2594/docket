"use client";

import { useState } from "react";

/** An image from the files here, for whoever may see it. For anyone else, or if it isn't an image, there's a link. */
export function Picture({ id, label }: { id: string; label: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <p className="picture">
      <a href={`/go/file/${id}`} className={failed ? "chip chip--thing" : undefined}>
        {/* It can fail before this is ready to hear of it. */}
        {failed ? label : <img src={`/api/files/${id}?view`} alt={label} loading="lazy" ref={(el) => void (el?.complete && !el.naturalWidth && setFailed(true))} onError={() => setFailed(true)} />}
      </a>
    </p>
  );
}
