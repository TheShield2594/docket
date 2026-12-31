import { fileURLToPath } from "node:url";
import type { ModuleMigrations } from "@platform/db";

/** Only for scripts that set up a database, as it needs the folder on disk. */
export const billingMigrations: ModuleMigrations = { moduleId: "billing", folder: fileURLToPath(new URL("../drizzle", import.meta.url)) };
