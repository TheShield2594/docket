const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What to paste into another site to show a form there. A plain frame: no script of ours runs in their page. */
export function embedCode(base: string, slug: string, title: string): string {
  return `<iframe\n  src="${escape(`${base.replace(/\/+$/, "")}/embed/${slug}`)}"\n  title="${escape(title)}"\n  style="width: 100%; height: 700px; border: 0"\n  loading="lazy"\n></iframe>`;
}
