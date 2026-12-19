import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"],
    // A test process's first testApp starts Postgres, or waits for another process to, and builds the
    // migrated template; on the instance's 1/2 vCPU build machine that runs far past vitest's defaults.
    // Two minutes matches how long testApp itself waits for another process to start Postgres.
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
