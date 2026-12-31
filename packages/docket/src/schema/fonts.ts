/** Fonts the platform serves itself, that forms can use. The files, and the licences, are in `apps/web/public/fonts`. */
export interface FormFont {
  id: string;
  name: string;
  /** For CSS: its own name in `fonts.css`, then what to use while it loads or if it can't. */
  family: string;
  /** The file nearly every page needs, so that it can be asked for early. Each has every weight in it. */
  file: string;
}

export const SYSTEM_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
export const FONTS_CSS = "/fonts/fonts.css";
export const FORM_FONTS: readonly FormFont[] = [
  { id: "inter", name: "Inter", family: `"Inter", ${SYSTEM_FONT}`, file: "/fonts/inter-latin.6b956daf.woff2" },
  { id: "source-serif", name: "Source Serif", family: '"Source Serif 4", Georgia, "Times New Roman", serif', file: "/fonts/source-serif-latin.e8000c95.woff2" },
  { id: "atkinson-hyperlegible", name: "Atkinson Hyperlegible", family: `"Atkinson Hyperlegible Next", ${SYSTEM_FONT}`, file: "/fonts/atkinson-hyperlegible-latin.0a86f280.woff2" },
];
/** Undefined for the reader's own, and for one this platform doesn't have. */
export const formFont = (id: string): FormFont | undefined => FORM_FONTS.find((f) => f.id === id);
