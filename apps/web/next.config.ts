import type { NextConfig } from "next";

/**
 * The respondent view loads nothing from anywhere but this server: no third-party
 * scripts, fonts, analytics or pixels. The policy below makes that a browser-enforced
 * rule rather than a promise.
 */
const respondentCsp = [
  "default-src 'self'",
  // Next.js inlines a small bootstrap script; nothing external is allowed.
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

// Forms whose owners let other sites show them. What a frame may load is no different; only
// who may frame it is. The page itself refuses forms that don't allow it.
const embeddedCsp = respondentCsp.replace("frame-ancestors 'none'", "frame-ancestors *");

const common = [
  // Other sites never learn where someone came from. With "no-referrer" browsers also hide it from this
  // one, and Next refuses forms sent before a page's script has loaded, as it can't tell they're ours.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), display-capture=(), geolocation=(), interest-cohort=(), browsing-topics=()" },
];

const config: NextConfig = {
  transpilePackages: ["@platform/docket", "@platform/core", "@platform/auth", "@platform/billing", "@platform/storage", "@platform/db", "@platform/mail", "@platform/team"],
  serverExternalPackages: ["pg", "imapflow", "nodemailer", "mailparser", "html-to-text", "sanitize-html", "yjs", "web-push"],
  poweredByHeader: false,
  async headers() {
    return [
      // This site may frame its own pages: two apps side by side, and a file's preview.
      { source: "/:path*", headers: common },
      // All but embedded forms: this header can't be taken back by a later rule, or name everyone.
      { source: "/((?!embed/).*)", headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }] },
      { source: "/embed/:path*", headers: [{ key: "Content-Security-Policy", value: embeddedCsp }] },
      { source: "/f/:path*", headers: [{ key: "Content-Security-Policy", value: respondentCsp }, { key: "X-Frame-Options", value: "DENY" }] },
      // A logo is a picture and nothing else, whatever is in the file.
      { source: "/f/:slug/logo/:id", headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; sandbox" }] },
      // Each font's name changes with what's in it. The list of them keeps its name.
      { source: "/fonts/:file.woff2", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      { source: "/fonts/fonts.css", headers: [{ key: "Cache-Control", value: "public, max-age=3600" }] },
      // Booking pages are for people outside too, and load as little.
      { source: "/book/:path*", headers: [{ key: "Content-Security-Policy", value: respondentCsp }, { key: "X-Frame-Options", value: "DENY" }] },
      // Guests' pages show one channel, and their links let someone in.
      {
        source: "/guest/:path*",
        headers: [
          { key: "Content-Security-Policy", value: respondentCsp },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cache-Control", value: "private, no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // The one place a camera, microphone or screen can be used. Nothing may frame it.
      { source: "/call/:path*", headers: [{ key: "Permissions-Policy", value: "camera=(self), microphone=(self), display-capture=(self), geolocation=(), interest-cohort=(), browsing-topics=()" }, { key: "X-Frame-Options", value: "DENY" }] },
      // Links to finish, change or add to a response carry a private token: never cache the page or let search engines keep it.
      ...["resume", "edit", "part"].map((what) => ({
        source: `/f/:slug/${what}/:token`,
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      })),
    ];
  },
};

export default config;
