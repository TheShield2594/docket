/**
 * What browsers in a call tell each other besides sound and pictures: short messages, reactions and raised hands.
 * It goes through the call server and is kept nowhere. Whatever arrives was written by someone else's browser, so
 * it's checked before it's shown. Who it's from is never in it: the call server says that.
 */
export const CALL_TOPIC = "talk";
export const CALL_REACTIONS = ["👍", "👏", "❤️", "😂", "🎉", "🤔"] as const;
export const CALL_TEXT = 1000;

export type CallTalk = { type: "say"; text: string } | { type: "react"; emoji: string } | { type: "hand"; up: boolean };

export const encodeTalk = (t: CallTalk): Uint8Array<ArrayBuffer> => new TextEncoder().encode(JSON.stringify(t));

/** Null for anything that isn't one of these. */
export function decodeTalk(bytes: Uint8Array): CallTalk | null {
  if (bytes.byteLength > 8000) return null;
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const t = v as Record<string, unknown>;
  if (t.type === "say" && typeof t.text === "string" && t.text.trim() && t.text.length <= CALL_TEXT) return { type: "say", text: t.text };
  if (t.type === "react" && (CALL_REACTIONS as readonly unknown[]).includes(t.emoji)) return { type: "react", emoji: t.emoji as string };
  if (t.type === "hand" && typeof t.up === "boolean") return { type: "hand", up: t.up };
  return null;
}
