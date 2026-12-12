/**
 * Where Docket's SQL migrations live, for `runMigrations`. A separate entry point
 * (`@platform/docket/migrations`) because it resolves a folder on disk: only
 * deploy scripts import it, never the app bundle.
 */
import { fileURLToPath } from "node:url";
import type { ModuleMigrations } from "@platform/db";

export const docketMigrations: ModuleMigrations = {
  moduleId: "docket",
  folder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
};
