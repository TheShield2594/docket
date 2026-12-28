"use client";

import { offerUndo } from "@/components/undo";
import { undoInbox, type Changed } from "./actions";

/** Runs a change and, when it worked, says so with a way to take it back. */
export const undoable = (text: string, action: () => Promise<Changed>) => async (): Promise<Changed> => {
  const result = await action();
  const { undo } = result;
  if (!result.error) offerUndo({ text, undo: undo && (undo.items.length || undo.task || undo.thread) ? () => undoInbox(undo) : undefined });
  return result;
};

export const several = (n: number, text: string): string => (n === 1 ? text : `${n} notifications: ${text.toLowerCase()}`);
