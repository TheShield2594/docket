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

const common = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=(), browsing-topics=()" },
];

const config: NextConfig = {
  transpilePackages: ["@platform/docket", "@platform/core", "@platform/auth", "@platform/billing", "@platform/storage", "@platform/db"],
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: [...common, { key: "X-Frame-Options", value: "DENY" }] },
      { source: "/f/:path*", headers: [{ key: "Content-Security-Policy", value: respondentCsp }] },
    ];
  },
  async redirects() {
    return [{ source: "/", destination: "/docket", permanent: false }];
  },
};

export default config;
