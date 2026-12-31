"use client";

import { useState, useTransition } from "react";
import { AddEmoji, EmojiPicker, useFavourites } from "@/components/emoji-picker";
import { ActionButton, reach } from "@/components/forms";
import { QUICK, rememberEmoji } from "@/lib/emoji";
import { react } from "./actions";

/** Three favourites to react with at once, and a button for all the others. Without `quick`, only that button. */
export function React({ id, quick = false, className }: { id: string; quick?: boolean; className?: string }) {
  const favourites = useFavourites(QUICK);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <>
      {quick &&
        favourites.map((e) => (
          <ActionButton
            key={e}
            action={() => {
              rememberEmoji(e);
              return react(id, e);
            }}
            aria-label={`React with ${e}`}
            title={`React with ${e}`}
            className="tool tool--quick"
          >
            {e}
          </ActionButton>
        ))}
      <EmojiPicker label="React with an emoji" className={className} disabled={pending} onPick={(e) => start(async () => setError((await reach(() => react(id, e)))?.error))}>
        <AddEmoji />
      </EmojiPicker>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
