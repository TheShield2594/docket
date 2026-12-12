/** WCAG 2 contrast between two `#RRGGBB` colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

export interface ContrastCheck {
  pair: string;
  ratio: number;
  /** Minimum WCAG 2.2 AA ratio for this pair: 4.5 for text, 3 for borders and controls. */
  needs: number;
  ok: boolean;
}

/** The colour pairs the respondent page relies on, checked against WCAG 2.2 AA. */
export function themeContrast(colors: { primary: string; background: string; surface: string; text: string; muted: string; error: string }): ContrastCheck[] {
  const check = (pair: string, a: string, b: string, needs: number): ContrastCheck => {
    const ratio = contrastRatio(a, b);
    return { pair, ratio, needs, ok: ratio >= needs };
  };
  return [
    check("Text on the background", colors.text, colors.background, 4.5),
    check("Secondary text on the background", colors.muted, colors.background, 4.5),
    check("Text on panels", colors.text, colors.surface, 4.5),
    check("Button text (white) on the main colour", "#FFFFFF", colors.primary, 4.5),
    check("Links and outlined buttons on the background", colors.primary, colors.background, 4.5),
    check("Error messages on the background", colors.error, colors.background, 4.5),
  ];
}
