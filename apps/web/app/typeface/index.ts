import localFont from "next/font/local";

/** The platform's own typeface, served from here like everything else. Schibsted Grotesk, under the licence beside it. */
export const grotesk = localFont({ src: "./schibsted-grotesk.woff2", weight: "400 900", variable: "--grotesk" });
