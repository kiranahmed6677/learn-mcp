import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime (workerd), using the same Worker
// and settings as `wrangler dev` and `wrangler deploy`.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          // Test-only values, so tests never depend on your .dev.vars (CI has none).
          // localhost, because MCP resources must be https except on loopback hosts.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          BETTER_AUTH_URL: "http://localhost:8787",
          // Better Auth's tables, applied to the test D1 by test/apply-migrations.ts.
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // The first request in each test file loads Better Auth and its plugins into
    // the Workers runtime, which takes about 15 seconds the first time. 30 seconds
    // leaves room for that without hiding a test that really hangs.
    testTimeout: 30_000,
  },
});
