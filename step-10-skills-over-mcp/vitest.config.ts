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
      // The Worker as deployed: its database role is stockroom_connector.
      workerProject("worker", { include: ["test/**/*.test.ts"], exclude: ["test/queries/**"] }),
      // The same Worker connected as the owner, which skips row-level security, to
      // check the company filter in the queries themselves (test/queries/).
      workerProject("queries", { include: ["test/queries/**/*.test.ts"] }, () => ({ HYPERDRIVE: ownerDatabaseUrl(), HYPERDRIVE_ENTERPRISE: enterpriseOwnerDatabaseUrl() })),
      {
        // The scripts run in Node, and so do the widgets' small functions.
        test: {
          name: "node",
          include: ["scripts/**/*.test.ts", "widgets/**/*.test.ts"],
          environment: "node",
          testTimeout: 30_000,
        },
      },
    ],
  },
});

/**
 * Tests that run inside the Workers runtime (workerd), using the same Worker and
 * settings as `wrangler dev` and `wrangler deploy`.
 */
function workerProject(name: string, files: { include: string[]; exclude?: string[] }, hyperdrives?: () => Record<string, string>) {
  return {
    plugins: [
      cloudflareTest(async () => ({
        wrangler: { configPath: "./wrangler.jsonc" },
        // Never call Cloudflare from a test: no network, no login and no cost.
        remoteBindings: false,
        miniflare: {
          bindings: {
            // Test-only values, so tests never depend on your .dev.vars (CI has none).
            // localhost, because MCP resources must be https except on loopback hosts.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
            BETTER_AUTH_URL: "http://localhost:8787",
            // The stand-in for the embeddings model (src/embeddings/test-embedder.ts).
            EMBEDDINGS: "test",
            // Better Auth's tables, applied to the test D1 by test/apply-migrations.ts.
            TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
            // This run's own Postgres database (scripts/test-database.ts), as the
            // owner. Only the tests use it (asOwner in test/helpers.ts); the
            // Worker has just its Hyperdrive bindings.
            TEST_OWNER_DATABASE_URL: ownerDatabaseUrl(),
            TEST_ENTERPRISE_OWNER_DATABASE_URL: enterpriseOwnerDatabaseUrl(),
          },
          ...(hyperdrives ? { hyperdrives: hyperdrives() } : {}),
        },
      })),
    ],
    test: {
      name,
      ...files,
      setupFiles: ["./test/apply-migrations.ts"],
      // The first request in each test file loads Better Auth and its plugins into
      // the Workers runtime, which takes about 15 seconds the first time. 30 seconds
      // leaves room for that without hiding a test that really hangs.
      testTimeout: 30_000,
    },
  };
}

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
  return testUrl("STEP10_TEST_OWNER_DATABASE_URL");
}

function enterpriseOwnerDatabaseUrl(): string {
  return testUrl("STEP10_TEST_ENTERPRISE_OWNER_DATABASE_URL");
}

function testUrl(name: string): string {
  const url = process.env[name];
  if (!url) throw new Error("No test database: scripts/test-database.ts (the globalSetup) didn't run or failed.");
  return url;
}
