import { defineModule } from "@platform/core";

/** Docket's manifest: what the platform shell needs to know about the module. */
export const docketModule = defineModule({
  id: "docket",
  name: "Docket",
  nav: [
    { label: "Responses", href: "/docket/responses" },
    { label: "Forms", href: "/docket" },
  ],
  /** Reported to billing. Going over a limit never blocks or hides a response. */
  usageMetrics: ["responses", "storage_bytes"],
});
