import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // Table declarations: their callbacks only run when drizzle-kit generates SQL.
      // The generated SQL itself is exercised by test/db.test.ts against PostgreSQL.
      exclude: ["src/server/db/schema.ts"],
      thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 },
    },
  },
});
