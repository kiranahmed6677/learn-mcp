import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Here, not inside the worker project: the Workers pool resolves require()
  // calls through the root config's plugins.
  plugins: [pgCloudflareForRequire()],
  test: {
    // Runs once before everything: creates this run's own Postgres database on
    // your Neon test branch and migrates it; drops it after the last test.
    globalSetup: ["./scripts/test-database.ts"],
    projects: [
      {
        // The Worker's tests run inside the Workers runtime (workerd), using the
        // same Worker and settings as `wrangler dev` and `wrangler deploy`.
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
                // This run's own Postgres database (scripts/test-database.ts), as the
                // owner. Only the tests use it (asOwner in test/helpers.ts); the
                // Worker has just its HYPERDRIVE binding, as the connector role.
                TEST_OWNER_DATABASE_URL: ownerDatabaseUrl(),
              },
            },
          })),
        ],
        test: {
          name: "worker",
          include: ["test/**/*.test.ts"],
          setupFiles: ["./test/apply-migrations.ts"],
          // The first request in each test file loads Better Auth and its plugins into
          // the Workers runtime, which takes about 15 seconds the first time. 30 seconds
          // leaves room for that without hiding a test that really hangs.
          testTimeout: 30_000,
        },
      },
      {
        // The migration runner is a Node script, so its tests run in Node.
        test: {
          name: "node",
          include: ["scripts/**/*.test.ts"],
          environment: "node",
          testTimeout: 30_000,
        },
      },
    ],
  },
});

/**
 * Tests only. pg opens its TCP socket with require("pg-cloudflare"), whose
 * package serves the real code under the "workerd" condition and an empty
 * file otherwise. wrangler's bundler (dev and deploy) picks the real one; the
 * test runner does for import but not for require, so pg would get the empty
 * file ("CloudflareSocket is not a constructor"). This points it at the real one.
 */
function pgCloudflareForRequire(): Plugin {
  const real = path.join(import.meta.dirname, "node_modules/pg-cloudflare/dist/index.js");
  return {
    name: "pg-cloudflare-for-require",
    enforce: "pre",
    resolveId: (id) => (id === "pg-cloudflare" ? real : null),
  };
}

function ownerDatabaseUrl(): string {
  const url = process.env.STEP06_TEST_OWNER_DATABASE_URL;
  if (!url) throw new Error("No test database: scripts/test-database.ts (the globalSetup) didn't run or failed.");
  return url;
}
