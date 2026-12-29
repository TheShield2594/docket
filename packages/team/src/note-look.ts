/** How a note is told apart at a glance: an emoji before its title, and a colour or picture across the top. */

export const NOTE_TONES = ["stone", "moss", "sea", "dusk", "clay", "straw"] as const;
export type NoteTone = (typeof NOTE_TONES)[number];

export type NoteCover = { type: "tone"; tone: NoteTone } | { type: "file"; id: string };

export function readCover(cover: string | null | undefined): NoteCover | null {
  const m = /^(tone|file):(\w{1,64})$/.exec(cover ?? "");
  if (!m) return null;
  if (m[1] === "file") return { type: "file", id: m[2]! };
  return (NOTE_TONES as readonly string[]).includes(m[2]!) ? { type: "tone", tone: m[2] as NoteTone } : null;
}

/** One emoji, whole, or null for anything else. Some are several characters joined: a family, a flag, a skin tone. */
export function readIcon(text: string): string | null {
  const t = text.trim();
  if (!t || t.length > 40) return null;
  if ([...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(t)].length !== 1) return null;
  return /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}$|[0-9#*]\uFE0F?\u20E3$)/u.test(t) ? t : null;
}
