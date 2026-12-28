"use client";

import { ActionButton } from "@/components/forms";
import { offerUndo } from "@/components/undo";
import { muteThread, undoMail } from "../actions";

export function MuteThread({ id, muted }: { id: string; muted: boolean }) {
  const run = async () => {
    const result = await muteThread(id, !muted);
    const { undo } = result;
    if (!result.error && undo) offerUndo({ text: muted ? "Conversation unmuted" : "Conversation muted", undo: () => undoMail(undo) });
    return result;
  };
  return <ActionButton action={run}>{muted ? "Unmute conversation" : "Mute conversation"}</ActionButton>;
}
