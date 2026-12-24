/**
 * Mail as its sender laid it out, made safe to show.
 *
 * It's only ever shown in a frame where nothing can run (see `ORIGINAL_CSP`), so
 * cleaning it isn't the only thing between a message and someone's session. It
 * also keeps a message from leading its reader elsewhere by itself, and from
 * telling its sender that it was opened.
 */
import sanitize from "sanitize-html";

/** Longer ones are shown as text only. */
export const MAX_ORIGINAL = 1_000_000;

/** What a frame with someone's mail in it may do: be looked at, and open links in a new tab. */
export const originalCsp = (images: boolean): string =>
  ["default-src 'none'", "style-src 'unsafe-inline'", `img-src data:${images ? " https:" : ""}`, "form-action 'none'", "base-uri 'none'", "frame-ancestors 'self'", "sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox"].join("; ");

/** Whether its layout matters, rather than being plain writing that happens to be HTML, and whether it has images from elsewhere. */
export const traitsOf = (html: string) => ({
  rich: /<(?:table|img)\b/i.test(html),
  // Each search stops at the next tag and allows only so many spaces, so a hostile message can't make it slow.
  remote: /<img\b[^<]*?\bsrc\s{0,9}=\s{0,9}["']?\s{0,9}(?:https?:)?\/\//i.test(html) || /url\(\s{0,9}["']?\s{0,9}(?:https?:)?\/\//i.test(html),
});

/** An address on the web, or null. Ones without a scheme are taken as https. */
function webAddress(value: string | undefined): URL | null {
  try {
    const url = new URL((value ?? "").trim().replace(/^\/\//, "https://"));
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

export interface ShowOptions {
  /** Load images from elsewhere, which tells their owner the message was opened. */
  images: boolean;
  /** This site, which images aren't loaded from: they'd be asked for as the reader. */
  ownHost?: string | undefined;
  /** Images that came with the message, by Content-ID, as data addresses. */
  inline?: Map<string, string> | undefined;
}

const LAYOUT = ["style", "class", "align", "valign", "bgcolor", "width", "height", "dir", "lang", "title"];

export function cleanHtml(html: string, { images, ownHost, inline }: ShowOptions): string {
  const source = (src: string | undefined): string | null => {
    const value = (src ?? "").trim();
    if (/^cid:/i.test(value)) {
      const id = value.slice(4);
      return inline?.get(id) ?? inline?.get(safeDecode(id)) ?? null;
    }
    if (/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(value)) return value;
    const url = images ? webAddress(value) : null;
    if (!url || url.host === ownHost) return null;
    url.protocol = "https:";
    return url.href;
  };
  const body = sanitize(html, {
    allowedTags: [...sanitize.defaults.allowedTags, "img", "style", "center", "font", "strike", "big", "tt", "ins", "del"],
    // Nothing in the frame can run, and styles can't load anything the policy doesn't allow.
    allowVulnerableTags: true,
    allowedAttributes: { "*": LAYOUT, a: ["href", "target", "rel"], img: ["src", "alt"], font: ["color", "face", "size"], table: ["border", "cellpadding", "cellspacing"], td: ["colspan", "rowspan", "nowrap"], th: ["colspan", "rowspan", "nowrap"], ol: ["start", "type"], ul: ["type"], li: ["value"] },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["https", "data"] },
    allowProtocolRelative: false,
    parseStyleAttributes: false,
    nestingLimit: 300,
    transformTags: {
      a: (tagName, { href, ...rest }) => ({ tagName, attribs: { ...rest, ...(href ? { href, target: "_blank", rel: "noopener noreferrer nofollow" } : {}) } }),
      img: (tagName, { src, ...rest }) => {
        const from = source(src);
        const { srcset: _, ...attribs } = rest;
        return { tagName, attribs: { ...attribs, ...(from ? { src: from } : {}) } };
      },
    },
  });
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html{color-scheme:light}body{margin:0;padding:16px;background:#fff;color:#1a1a1a;font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%}img:not([src]){display:none}</style></head><body>${body}</body></html>`;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
