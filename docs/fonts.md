# Fonts

Nothing here loads a font from another site. Two sets are kept in the app:

- `apps/web/app/typeface`: Schibsted Grotesk, which the platform's own pages use.
- `apps/web/public/fonts`: fonts forms can use, chosen under Theme in the form builder: Inter, Source Serif
  and Atkinson Hyperlegible. Forms use the reader's own font unless one is chosen.

All are under the SIL Open Font License 1.1, which is beside each. They were taken from the Fontsource packages
(`@fontsource-variable/…`), which split them by alphabet. Only Latin and extended Latin are kept, so other
alphabets are shown in the reader's own font. Each file holds every weight.

## Adding one

1. Put its WOFF2 files in `apps/web/public/fonts`, with part of their hash in the name, as browsers keep them for a year.
   Add its licence as `<id>.LICENSE.txt`.
2. Add an `@font-face` for each to `fonts.css`, with `font-display: swap` and its `unicode-range`.
3. Add it to `FORM_FONTS` in `packages/docket/src/schema/fonts.ts`. A test checks that the files are there.

A font's ID is in published forms, so don't change or remove one that's in use. A form whose font is missing
falls back to the reader's own.
