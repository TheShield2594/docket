import { formFont, SYSTEM_FONT } from "../../schema/fonts";
import type { FormDefinition } from "../../schema/form";

const RADIUS = { none: "0", sm: "3px", md: "6px", lg: "12px" } as const;

/** The form's theme as CSS custom properties for `.dk-root`. Colours were validated as hex by the schema. */
export function themeStyle(theme: FormDefinition["theme"]): Record<string, string> {
  return {
    "--dk-primary": theme.colors.primary,
    "--dk-background": theme.colors.background,
    "--dk-surface": theme.colors.surface,
    "--dk-text": theme.colors.text,
    "--dk-muted": theme.colors.muted,
    "--dk-error": theme.colors.error,
    "--dk-font": formFont(theme.font)?.family ?? SYSTEM_FONT,
    "--dk-radius": RADIUS[theme.radius],
  };
}

/** Today's date (YYYY-MM-DD) in the form's time zone, for `today()`. */
export function todayIn(timeZone: string | undefined, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
