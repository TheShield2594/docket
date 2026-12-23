/** Where the team apps' SQL migrations live. Only deploy scripts import this, never the app bundle. */
import { fileURLToPath } from "node:url";
import type { ModuleMigrations } from "@platform/db";

export const teamMigrations: ModuleMigrations = { moduleId: "team", folder: fileURLToPath(new URL("../../drizzle", import.meta.url)) };
