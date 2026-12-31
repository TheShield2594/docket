import { defineConfig } from "drizzle-kit";

// Generates SQL migrations from src/schema.ts: pnpm db:generate --name <what>
export default defineConfig({ dialect: "postgresql", schema: "./src/schema.ts", out: "./drizzle" });
