import { defineConfig } from "vitest/config";

// Many tests make a database of their own, and run beside other packages' tests: a busy machine can need over five seconds.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], testTimeout: 20_000, hookTimeout: 20_000 } });
