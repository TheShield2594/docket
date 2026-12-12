import { defineConfig } from "drizzle-kit";

// Generates SQL migrations from src/server/db/schema.ts. No database connection is needed to generate.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
});
